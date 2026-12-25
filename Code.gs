/**
 * 고등학교 생활기록부(세특·창체·행특) 작성 보조 백엔드 (Google Apps Script)
 * - 보안: PIN 해시(SHA-256 + Salt) 서버 검증, 5회 오입력 15분 잠금, 만료형 세션 토큰
 * - LLM 라우팅: Gemini(기본), Claude, ChatGPT (API 키는 ScriptProperties 전용 보관)
 * - 데이터 분리: 반별 시트 자동 생성 (Roster_<반>, Entries_<반>, Drafts_<반>)
 * - 개인정보 보호: 학생 성명·학번·기록·초안은 콘솔/로그에 절대 출력하지 않음
 */

const APP_CONFIG = {
  VERSION: '1.0.0',
  DEFAULT_CLASS: '1반',
  DEFAULT_CLASSES: ['1반', '2반', '3반', '4반', '5반', '6반'],
  MAX_PIN_ATTEMPTS: 5,
  LOCKOUT_MS: 15 * 60 * 1000, // 15분
  DEFAULT_SESSION_TTL_MIN: 240, // 4시간
  MAX_ACTIVE_SESSIONS: 20,
  VALID_AREAS: ['대수', '인공지능수학', '미적분Ⅰ', '기하', '자율', '진로', '행동특성', '동아리활동'],
  VALID_LEVELS: ['최하', '하', '중하', '중중', '중상', '상', '최상'],
  VALID_PROVIDERS: ['gemini', 'claude', 'openai'],
  DEFAULT_MODELS: {
    gemini: 'gemini-2.5-flash',
    claude: 'claude-sonnet-4-20250514',
    openai: 'gpt-4.1-mini'
  }
};

const SHEET_HEADERS = {
  Settings: ['Key', 'Value', 'UpdatedAt'],
  AuditLog: ['Timestamp', 'Action', 'ClassName', 'Status', 'Detail'],
  Roster: ['StudentId', 'Name', 'Career', 'UpdatedAt'],
  Entries: ['EntryKey', 'StudentId', 'Area', 'ActivityText', 'Level', 'TargetBytes', 'SearchFlag', 'UpdatedAt'],
  Drafts: [
    'VersionId', 'StudentId', 'Area', 'VersionNum', 'VersionLabel',
    'Content', 'ByteCount', 'Level', 'TargetBytes', 'Provider',
    'Model', 'ActionNote', 'CreatedAt'
  ]
};

const CURRICULUM_2022_CONTEXT = {
  '대수': '2022 개정 교육과정 [대수]: 지수함수와 로그함수, 삼각함수, 수열의 성질과 규칙성 탐구, 수리적 모델링 및 대수적 추론 역량 중심.',
  '인공지능수학': '2022 개정 교육과정 [인공지능수학]: 텍스트·이미지 자료의 수학적 표현(벡터·행렬), 분류와 예측 모델, 손실함수와 최적화, 경사하강법 등 수학 원리 기반 탐구 중심.',
  '미적분Ⅰ': '2022 개정 교육과정 [미적분Ⅰ]: 함수의 극한과 연속, 미분계수와 도함수의 활용, 부정적분과 정적분의 변화율·누적량 해석 및 실생활 변화 현상 모델링 중심.',
  '기하': '2022 개정 교육과정 [기하]: 이차곡선, 공간도형과 공간좌표, 평면벡터의 기하학적 의미와 대수적 표현 연결, 공간 시각화 및 논증 역량 중심.',
  '자율': '창의적 체험활동 [자율·자치활동]: 학급·학교 공동체 문제 발견, 자치적 기획·실행, 협업과 성찰의 구체적 행동 변화 중심.',
  '진로': '창의적 체험활동 [진로활동]: 자기 이해와 학업·탐구 관심사의 확장 과정, 주체적 탐색과 실천 경험 중심(직접 직업명·학과명 노출 금지).',
  '행동특성': '행동특성 및 종합의견: 교사가 일상과 수업·생활 속에서 직접 관찰한 인성, 협업 태도, 회복탄력성, 학습 습관, 잠재력의 구체적 일화 중심.',
  '동아리활동': '창의적 체험활동 [동아리활동]: 동아리 내 역할 수행, 프로젝트 기획·실험·제작·발표 과정에서의 기여와 심화 탐구 중심.'
};

const LEVEL_RUBRICS = {
  '최하': '기초 개념 이해와 과제 참여에 교사·동료의 지속적 안내가 필요한 단계. 과장 없이 성실히 참여한 최소한의 실행 사실과 점진적 개선 의지 중심으로 담백하고 교육적으로 서술.',
  '하': '안내된 절차에 따라 기본 활동을 완수하고 핵심 용어를 확인하는 단계. 주어진 조건을 따라 직접 수행한 사실과 기초적 이해 도달 과정을 솔직하고 긍정적으로 서술.',
  '중하': '기본 원리를 이해하고 익숙한 유형의 탐구 활동을 스스로 수행할 수 있는 단계. 활동 중 겪은 시행착오를 교정하며 기본 결론에 도달한 과정을 구체적으로 서술.',
  '중중': '교과 핵심 개념을 정확히 적용하여 수행활동을 안정적으로 해결하고 결과를 정리하는 단계. 본인이 직접 선택한 방법과 관찰한 근거를 균형 있게 서술.',
  '중상': '개념 간 연결을 스스로 파악하고 조건을 변형하거나 추가 검증을 시도하는 단계. 능동적 질문 제기, 직접 실행 및 비교 분석을 통한 의미 있는 통찰을 생생하게 서술.',
  '상': '심화 개념을 정교하게 적용하고 독자적 가설·모델·증명 또는 구현 과정을 논리적으로 전개하는 단계. 오류 검증과 일반화 과정, 높은 수학적·탐구적 엄밀성을 구체적 근거로 서술.',
  '최상': '교과 경계를 확장하는 창의적 문제 설정과 엄밀한 논증·실증적 검증을 주도하며 동료 학습까지 이끄는 탁월한 단계. 고차원적 사고 전환과 독창적 산출물·실행 과정을 과장 없는 사실 근거로 밀도 있게 서술.'
};

const REVISION_PRESETS = {
  expand: {
    label: '늘려줘',
    instruction: '기존 핵심 사실과 학생이 직접 수행한 맥락을 유지하면서 탐구 과정의 전개, 관찰 근거, 사고의 전환을 보다 구체적이고 밀도 있게 보강하여 분량을 자연스럽게 늘려라.'
  },
  shorten: {
    label: '줄여줘',
    instruction: '중복 수식어와 불필요한 배경 설명을 과감히 덜어내고, 학생의 직접 실행·관찰·성장 근거만 선명하게 남도록 간결하고 압축적으로 줄여라.'
  },
  levelUp: {
    label: '수준 높여줘',
    instruction: '허위 사실을 지어내지 않는 범위 내에서 서술의 학업적 깊이, 개념 연결의 정교함, 논리적 엄밀성과 탐구 주도성이 돋보이도록 어휘와 문장 구조를 한 단계 격상시켜라.'
  },
  levelDown: {
    label: '수준 낮춰줘',
    instruction: '과도하게 포장되거나 학생 수준을 넘어서는 과장된 표현을 걷어내고, 기초 이해·성실한 참여·단계적 수행 과정이 담백하고 현실적으로 드러나도록 톤을 낮춰라.'
  },
  actionFocus: {
    label: '실행·탐구 중심 강화(검색 축소)',
    instruction: '단순 인터넷 검색, 자료 조사, 요약 정리 위주의 표현을 대폭 축소하거나 배경으로만 짧게 처리하고, 학생이 직접 계산·실험·구현·비교·측정·검증·관찰한 능동적 실행 과정 중심으로 재구성하라.'
  },
  subtleCareer: {
    label: '진로 은근히 반영',
    instruction: '입력된 진로 키워드의 직업명·학과명을 절대 직접 쓰지 말고, 그 분야에서 중시하는 문제 해결 관점, 분석 태도, 탐구 소재의 맥락만 문장 속에 자연스럽고 은근하게 스며들게 수정하라.'
  },
  addEvidence: {
    label: '근거·사례 보강',
    instruction: '추상적 평가 표현(성실함, 우수함, 적극적임 등)을 줄이고, 활동 기록에 나타난 구체적 행동 장면, 관찰 사실, 산출물·계산·검증 사례를 근거로 보강하여 생생하게 서술하라.'
  }
};

/* ============================================================================
 * 1. 관리자 초기 설정 함수 (Apps Script 에디터에서 직접 1회 실행 가능)
 * ============================================================================ */

/**
 * 기본 시트(Settings, AuditLog)와 1반~6반 전체 시트를 한 번에 초기화합니다.
 * (Apps Script 에디터 상단에서 이 함수를 선택해 [실행]하세요.)
 */
function setupSheets() {
  ensureCoreSheets_();
  const classes = ensureDefaultClasses_();
  return '기본 시트 및 ' + classes.join(', ') + ' 시트(반별 Roster/Entries/Drafts 총 18개) 초기화 완료';
}

/**
 * 교사 PIN을 안전하게 설정/변경합니다. (매개변수가 필요하므로 다른 임시 함수에서 호출)
 * 예: function _runOnce() { setTeacherPin('원하는_6자리_PIN'); }
 */
function setTeacherPin(newPin) {
  const pinStr = String(newPin || '').trim();
  if (pinStr.length < 4) {
    throw new Error('PIN은 4자리 이상이어야 합니다. (초기 시트 생성은 상단 드롭다운에서 setupSheets를 선택해 실행하세요.)');
  }
  const props = PropertiesService.getScriptProperties();
  const salt = Utilities.getUuid().replace(/-/g, '');
  const hash = sha256Hex_(salt + ':' + pinStr);
  props.setProperties({
    TEACHER_PIN_SALT: salt,
    TEACHER_PIN_HASH: hash,
    AUTH_LOCK_STATE: JSON.stringify({ failedCount: 0, lockedUntil: 0 }),
    AUTH_SESSIONS: JSON.stringify({})
  });
  ensureCoreSheets_();
  ensureDefaultClasses_();
  appendAuditLog_('ADMIN_SET_PIN', '1반~6반', 'OK', 'PIN hash updated via editor');
  return 'PIN 해시 및 기본 6개 반(1반~6반) 시트가 안전하게 저장되었습니다.';
}

/**
 * PIN 잠금을 수동 해제합니다. (Apps Script 에디터 비상용)
 */
function resetPinLockout() {
  PropertiesService.getScriptProperties().setProperty(
    'AUTH_LOCK_STATE',
    JSON.stringify({ failedCount: 0, lockedUntil: 0 })
  );
  appendAuditLog_('ADMIN_RESET_LOCKOUT', '-', 'OK', 'Lockout cleared via editor');
  return '잠금이 해제되었습니다.';
}

function ensureDefaultClasses_() {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const defaults = APP_CONFIG.DEFAULT_CLASSES || ['1반', '2반', '3반', '4반', '5반', '6반'];
    for (let i = 0; i < defaults.length; i++) {
      ensureClassSheets_(defaults[i]);
    }
    const classes = listExistingClasses_();
    for (let j = 0; j < defaults.length; j++) {
      if (classes.indexOf(defaults[j]) === -1) classes.push(defaults[j]);
    }
    classes.sort(function (a, b) { return a.localeCompare(b, 'ko', { numeric: true }); });
    writeSetting_('classesJson', JSON.stringify(classes));
    return classes;
  } finally {
    lock.releaseLock();
  }
}

/* ============================================================================
 * 2. Web App 진입점 (doGet / doPost)
 * ============================================================================ */

function doGet() {
  return jsonResponse_({
    ok: true,
    service: 'NEIS-Saeteuk-Assistant',
    version: APP_CONFIG.VERSION,
    timestamp: new Date().toISOString()
  });
}

function doPost(e) {
  try {
    if (!e || !e.postData || !e.postData.contents) {
      return jsonResponse_({ ok: false, code: 'BAD_REQUEST', error: '요청 본문이 비어 있습니다.' });
    }
    let payload;
    try {
      payload = JSON.parse(e.postData.contents);
    } catch (parseErr) {
      return jsonResponse_({ ok: false, code: 'INVALID_JSON', error: 'JSON 파싱에 실패했습니다.' });
    }

    const action = String(payload.action || '').trim();
    if (!action) {
      return jsonResponse_({ ok: false, code: 'MISSING_ACTION', error: 'action 값이 필요합니다.' });
    }

    // 공개 엔드포인트
    if (action === 'ping') {
      return jsonResponse_({
        ok: true,
        service: 'NEIS-Saeteuk-Assistant',
        version: APP_CONFIG.VERSION,
        pinConfigured: isPinConfigured_(),
        providers: getProviderAvailability_()
      });
    }

    if (action === 'login') {
      return jsonResponse_(handleLogin_(payload));
    }

    // 이하 모든 요청은 유효한 세션 토큰 필수
    const token = extractSessionToken_(payload);
    const sessionCheck = validateSessionToken_(token);
    if (!sessionCheck.valid) {
      return jsonResponse_({
        ok: false,
        code: 'UNAUTHORIZED',
        error: '세션이 만료되었거나 유효하지 않습니다. 다시 로그인해 주세요.'
      });
    }

    // 인증된 액션 라우팅
    switch (action) {
      case 'verifySession':
        return jsonResponse_({
          ok: true,
          expiresAt: sessionCheck.expiresAt,
          providers: getProviderAvailability_()
        });
      case 'logout':
        return jsonResponse_(handleLogout_(token));
      case 'changePin':
        return jsonResponse_(handleChangePin_(payload));
      case 'getBootstrap':
        return jsonResponse_(handleGetBootstrap_());
      case 'saveSettings':
        return jsonResponse_(handleSaveSettings_(payload));
      case 'createClass':
        return jsonResponse_(handleCreateClass_(payload));
      case 'getClassData':
        return jsonResponse_(handleGetClassData_(payload));
      case 'saveRosterBulk':
        return jsonResponse_(handleSaveRosterBulk_(payload));
      case 'upsertStudent':
        return jsonResponse_(handleUpsertStudent_(payload));
      case 'deleteStudent':
        return jsonResponse_(handleDeleteStudent_(payload));
      case 'saveEntry':
        return jsonResponse_(handleSaveEntry_(payload));
      case 'generateDraft':
        return jsonResponse_(handleGenerateDraft_(payload));
      case 'reviseDraft':
        return jsonResponse_(handleReviseDraft_(payload));
      case 'saveManualDraft':
        return jsonResponse_(handleSaveManualDraft_(payload));
      case 'deleteDraftVersion':
        return jsonResponse_(handleDeleteDraftVersion_(payload));
      case 'checkDuplicates':
        return jsonResponse_(handleCheckDuplicates_(payload));
      default:
        return jsonResponse_({ ok: false, code: 'UNKNOWN_ACTION', error: '지원하지 않는 요청입니다.' });
    }
  } catch (err) {
    // 개인정보 유출 방지를 위해 최소 에러 메시지만 반환
    return jsonResponse_({
      ok: false,
      code: 'SERVER_ERROR',
      error: err && err.message ? String(err.message).slice(0, 300) : '서버 처리 중 오류가 발생했습니다.'
    });
  }
}

function jsonResponse_(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

/* ============================================================================
 * 3. 인증 · PIN 해시 검증 · 5회 잠금 · 세션 토큰
 * ============================================================================ */

function isPinConfigured_() {
  const props = PropertiesService.getScriptProperties();
  return Boolean(props.getProperty('TEACHER_PIN_SALT') && props.getProperty('TEACHER_PIN_HASH'));
}

function sha256Hex_(input) {
  const bytes = Utilities.computeDigest(
    Utilities.DigestAlgorithm.SHA_256,
    String(input),
    Utilities.Charset.UTF_8
  );
  let hex = '';
  for (let i = 0; i < bytes.length; i++) {
    const v = bytes[i] < 0 ? bytes[i] + 256 : bytes[i];
    hex += (v < 16 ? '0' : '') + v.toString(16);
  }
  return hex;
}

function safeEqual_(a, b) {
  const sa = String(a || '');
  const sb = String(b || '');
  if (sa.length !== sb.length) return false;
  let diff = 0;
  for (let i = 0; i < sa.length; i++) {
    diff |= sa.charCodeAt(i) ^ sb.charCodeAt(i);
  }
  return diff === 0;
}

function extractSessionToken_(payload) {
  if (payload && payload.token) return String(payload.token).trim();
  if (payload && payload.headers && payload.headers.Authorization) {
    const auth = String(payload.headers.Authorization).trim();
    return auth.replace(/^Bearer\s+/i, '').trim();
  }
  return '';
}

function handleLogin_(payload) {
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const props = PropertiesService.getScriptProperties();
    const salt = props.getProperty('TEACHER_PIN_SALT');
    const expectedHash = props.getProperty('TEACHER_PIN_HASH');
    if (!salt || !expectedHash) {
      return {
        ok: false,
        code: 'PIN_NOT_CONFIGURED',
        error: '서버에 PIN 해시가 설정되지 않았습니다. ScriptProperties 또는 setTeacherPin()을 먼저 설정하세요.'
      };
    }

    const now = Date.now();
    let lockState = { failedCount: 0, lockedUntil: 0 };
    try {
      const raw = props.getProperty('AUTH_LOCK_STATE');
      if (raw) lockState = JSON.parse(raw);
    } catch (_) {
      lockState = { failedCount: 0, lockedUntil: 0 };
    }

    // 현재 잠금 상태 확인
    if (lockState.lockedUntil && now < lockState.lockedUntil) {
      const remainSec = Math.ceil((lockState.lockedUntil - now) / 1000);
      appendAuditLog_('LOGIN_BLOCKED', '-', 'LOCKED', 'Locked attempt rejected');
      return {
        ok: false,
        code: 'LOCKED',
        locked: true,
        remainingAttempts: 0,
        maxAttempts: APP_CONFIG.MAX_PIN_ATTEMPTS,
        lockRemainingSec: remainSec,
        lockedUntilIso: new Date(lockState.lockedUntil).toISOString(),
        error: 'PIN 5회 연속 오입력으로 로그인 일시 잠금 상태입니다.'
      };
    }

    // 잠금 시간이 만료되었으면 초기화
    if (lockState.lockedUntil && now >= lockState.lockedUntil) {
      lockState = { failedCount: 0, lockedUntil: 0 };
    }

    const pinInput = String(payload.pin || '').trim();
    if (!pinInput) {
      return {
        ok: false,
        code: 'EMPTY_PIN',
        locked: false,
        remainingAttempts: Math.max(0, APP_CONFIG.MAX_PIN_ATTEMPTS - (lockState.failedCount || 0)),
        maxAttempts: APP_CONFIG.MAX_PIN_ATTEMPTS,
        error: 'PIN을 입력해 주세요.'
      };
    }

    const candidateHash = sha256Hex_(salt + ':' + pinInput);
    if (!safeEqual_(candidateHash, expectedHash)) {
      const nextCount = (lockState.failedCount || 0) + 1;
      if (nextCount >= APP_CONFIG.MAX_PIN_ATTEMPTS) {
        const lockedUntil = now + APP_CONFIG.LOCKOUT_MS;
        props.setProperty('AUTH_LOCK_STATE', JSON.stringify({ failedCount: nextCount, lockedUntil: lockedUntil }));
        appendAuditLog_('LOGIN_FAILED', '-', 'LOCKED', '5th failed attempt triggered lockout');
        return {
          ok: false,
          code: 'LOCKED',
          locked: true,
          remainingAttempts: 0,
          maxAttempts: APP_CONFIG.MAX_PIN_ATTEMPTS,
          lockRemainingSec: Math.ceil(APP_CONFIG.LOCKOUT_MS / 1000),
          lockedUntilIso: new Date(lockedUntil).toISOString(),
          error: 'PIN을 5회 연속 잘못 입력하여 15분간 잠금 처리되었습니다.'
        };
      }
      props.setProperty('AUTH_LOCK_STATE', JSON.stringify({ failedCount: nextCount, lockedUntil: 0 }));
      const remain = APP_CONFIG.MAX_PIN_ATTEMPTS - nextCount;
      appendAuditLog_('LOGIN_FAILED', '-', 'FAIL', 'Invalid PIN');
      return {
        ok: false,
        code: 'INVALID_PIN',
        locked: false,
        remainingAttempts: remain,
        maxAttempts: APP_CONFIG.MAX_PIN_ATTEMPTS,
        error: 'PIN이 일치하지 않습니다. (남은 시도 횟수: ' + remain + '회)'
      };
    }

    // 인증 성공 -> 잠금 초기화 및 세션 토큰 발급
    props.setProperty('AUTH_LOCK_STATE', JSON.stringify({ failedCount: 0, lockedUntil: 0 }));
    const ttlMin = parseInt(props.getProperty('SESSION_TTL_MINUTES') || String(APP_CONFIG.DEFAULT_SESSION_TTL_MIN), 10) || APP_CONFIG.DEFAULT_SESSION_TTL_MIN;
    const expiresAt = now + ttlMin * 60 * 1000;
    const rawToken = sha256Hex_(Utilities.getUuid() + ':' + now + ':' + Utilities.getUuid());
    const tokenHash = sha256Hex_(rawToken);

    const sessions = loadActiveSessions_(props, now);
    sessions[tokenHash] = { expiresAt: expiresAt, createdAt: now };
    saveActiveSessions_(props, sessions);

    ensureCoreSheets_();
    appendAuditLog_('LOGIN_SUCCESS', '-', 'OK', 'Session issued');

    return {
      ok: true,
      token: rawToken,
      expiresAt: expiresAt,
      expiresAtIso: new Date(expiresAt).toISOString(),
      ttlMinutes: ttlMin,
      providers: getProviderAvailability_()
    };
  } finally {
    lock.releaseLock();
  }
}

function validateSessionToken_(token) {
  if (!token || token.length < 32) return { valid: false };
  const props = PropertiesService.getScriptProperties();
  const now = Date.now();
  const sessions = loadActiveSessions_(props, now);
  const tokenHash = sha256Hex_(token);
  const rec = sessions[tokenHash];
  if (!rec || !rec.expiresAt || rec.expiresAt <= now) {
    return { valid: false };
  }
  return { valid: true, expiresAt: rec.expiresAt };
}

function handleLogout_(token) {
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const props = PropertiesService.getScriptProperties();
    const sessions = loadActiveSessions_(props, Date.now());
    const tokenHash = sha256Hex_(token);
    delete sessions[tokenHash];
    saveActiveSessions_(props, sessions);
    appendAuditLog_('LOGOUT', '-', 'OK', 'Session revoked');
    return { ok: true };
  } finally {
    lock.releaseLock();
  }
}

function handleChangePin_(payload) {
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const currentPin = String(payload.currentPin || '').trim();
    const newPin = String(payload.newPin || '').trim();
    if (!currentPin || newPin.length < 4) {
      return { ok: false, error: '현재 PIN과 4자리 이상의 새 PIN을 입력해 주세요.' };
    }
    const props = PropertiesService.getScriptProperties();
    const salt = props.getProperty('TEACHER_PIN_SALT');
    const expectedHash = props.getProperty('TEACHER_PIN_HASH');
    if (!safeEqual_(sha256Hex_(salt + ':' + currentPin), expectedHash)) {
      return { ok: false, error: '현재 PIN이 일치하지 않습니다.' };
    }
    const newSalt = Utilities.getUuid().replace(/-/g, '');
    const newHash = sha256Hex_(newSalt + ':' + newPin);
    props.setProperties({
      TEACHER_PIN_SALT: newSalt,
      TEACHER_PIN_HASH: newHash,
      AUTH_LOCK_STATE: JSON.stringify({ failedCount: 0, lockedUntil: 0 })
    });
    appendAuditLog_('CHANGE_PIN', '-', 'OK', 'PIN rotated via authenticated API');
    return { ok: true, message: 'PIN이 변경되었습니다. 다음 로그인부터 새 PIN을 사용하세요.' };
  } finally {
    lock.releaseLock();
  }
}

function loadActiveSessions_(props, now) {
  let rawMap = {};
  try {
    const text = props.getProperty('AUTH_SESSIONS');
    if (text) rawMap = JSON.parse(text);
  } catch (_) {
    rawMap = {};
  }
  const clean = {};
  const keys = Object.keys(rawMap);
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    if (rawMap[k] && rawMap[k].expiresAt > now) {
      clean[k] = rawMap[k];
    }
  }
  return clean;
}

function saveActiveSessions_(props, sessions) {
  const entries = Object.keys(sessions)
    .map(function (k) { return { k: k, v: sessions[k] }; })
    .sort(function (a, b) { return (b.v.createdAt || 0) - (a.v.createdAt || 0); })
    .slice(0, APP_CONFIG.MAX_ACTIVE_SESSIONS);
  const pruned = {};
  for (let i = 0; i < entries.length; i++) {
    pruned[entries[i].k] = entries[i].v;
  }
  props.setProperty('AUTH_SESSIONS', JSON.stringify(pruned));
}

function getProviderAvailability_() {
  const props = PropertiesService.getScriptProperties();
  return {
    gemini: {
      available: Boolean(props.getProperty('GEMINI_API_KEY')),
      model: props.getProperty('GEMINI_MODEL') || APP_CONFIG.DEFAULT_MODELS.gemini
    },
    claude: {
      available: Boolean(props.getProperty('CLAUDE_API_KEY')),
      model: props.getProperty('CLAUDE_MODEL') || APP_CONFIG.DEFAULT_MODELS.claude
    },
    openai: {
      available: Boolean(props.getProperty('OPENAI_API_KEY')),
      model: props.getProperty('OPENAI_MODEL') || APP_CONFIG.DEFAULT_MODELS.openai
    }
  };
}

/* ============================================================================
 * 4. 시트 관리 및 반별 완전 분리 저장 (Roster_<반>, Entries_<반>, Drafts_<반>)
 * ============================================================================ */

function getSpreadsheet_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) {
    const id = PropertiesService.getScriptProperties().getProperty('SPREADSHEET_ID');
    if (!id) throw new Error('연결된 스프레드시트를 찾을 수 없습니다. SPREADSHEET_ID를 설정하거나 컨테이너 바인딩 스크립트로 실행하세요.');
    return SpreadsheetApp.openById(id);
  }
  return ss;
}

function ensureCoreSheets_() {
  const ss = getSpreadsheet_();
  ensureSheetWithHeaders_(ss, 'Settings', SHEET_HEADERS.Settings);
  ensureSheetWithHeaders_(ss, 'AuditLog', SHEET_HEADERS.AuditLog);
}

function ensureSheetWithHeaders_(ss, name, headers) {
  let sheet = ss.getSheetByName(name);
  if (!sheet) {
    sheet = ss.insertSheet(name);
    sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
    sheet.setFrozenRows(1);
    sheet.getRange(1, 1, 1, headers.length).setFontWeight('bold');
  } else if (sheet.getLastRow() === 0) {
    sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
    sheet.setFrozenRows(1);
  }
  return sheet;
}

function sanitizeClassName_(raw) {
  const clean = String(raw || '')
    .trim()
    .replace(/[\[\]:*?\/\\\x27]/g, '')
    .replace(/\s+/g, '');
  if (!clean || clean.length > 20) {
    throw new Error('유효한 반 이름을 입력해 주세요. (1~20자, 특수문자 제외)');
  }
  return clean;
}

function classSheetNames_(className) {
  const c = sanitizeClassName_(className);
  return {
    className: c,
    roster: 'Roster_' + c,
    entries: 'Entries_' + c,
    drafts: 'Drafts_' + c
  };
}

function ensureClassSheets_(className) {
  const ss = getSpreadsheet_();
  const names = classSheetNames_(className);
  const roster = ensureSheetWithHeaders_(ss, names.roster, SHEET_HEADERS.Roster);
  const entries = ensureSheetWithHeaders_(ss, names.entries, SHEET_HEADERS.Entries);
  const drafts = ensureSheetWithHeaders_(ss, names.drafts, SHEET_HEADERS.Drafts);
  return { names: names, roster: roster, entries: entries, drafts: drafts };
}

function safeCell_(val) {
  if (val === null || val === undefined) return '';
  const s = String(val);
  return /^[=+\-@]/.test(s) ? "'" + s : s;
}

function appendAuditLog_(action, className, status, detail) {
  try {
    const ss = getSpreadsheet_();
    const sheet = ensureSheetWithHeaders_(ss, 'AuditLog', SHEET_HEADERS.AuditLog);
    sheet.appendRow([
      new Date().toISOString(),
      safeCell_(action),
      safeCell_(className || '-'),
      safeCell_(status),
      safeCell_(String(detail || '').slice(0, 120))
    ]);
  } catch (_) {
    // 감사 로그 기록 실패가 핵심 흐름을 막지 않도록 무시
  }
}

function readSettingsMap_() {
  const ss = getSpreadsheet_();
  const sheet = ensureSheetWithHeaders_(ss, 'Settings', SHEET_HEADERS.Settings);
  const lastRow = sheet.getLastRow();
  const map = {};
  if (lastRow < 2) return map;
  const rows = sheet.getRange(2, 1, lastRow - 1, 2).getValues();
  for (let i = 0; i < rows.length; i++) {
    const k = String(rows[i][0] || '').trim();
    if (k) map[k] = String(rows[i][1] || '');
  }
  return map;
}

function writeSetting_(key, value) {
  const ss = getSpreadsheet_();
  const sheet = ensureSheetWithHeaders_(ss, 'Settings', SHEET_HEADERS.Settings);
  const lastRow = sheet.getLastRow();
  const nowIso = new Date().toISOString();
  if (lastRow >= 2) {
    const keys = sheet.getRange(2, 1, lastRow - 1, 1).getValues();
    for (let i = 0; i < keys.length; i++) {
      if (String(keys[i][0]).trim() === key) {
        sheet.getRange(i + 2, 2, 1, 2).setValues([[safeCell_(value), nowIso]]);
        return;
      }
    }
  }
  sheet.appendRow([safeCell_(key), safeCell_(value), nowIso]);
}

function listExistingClasses_() {
  const ss = getSpreadsheet_();
  const sheets = ss.getSheets();
  const set = {};
  for (let i = 0; i < sheets.length; i++) {
    const n = sheets[i].getName();
    if (n.indexOf('Roster_') === 0) {
      const c = n.slice('Roster_'.length);
      if (c) set[c] = true;
    }
  }
  const settings = readSettingsMap_();
  if (settings.classesJson) {
    try {
      const arr = JSON.parse(settings.classesJson);
      if (Array.isArray(arr)) {
        for (let j = 0; j < arr.length; j++) {
          if (arr[j]) set[String(arr[j])] = true;
        }
      }
    } catch (_) {}
  }
  return Object.keys(set).sort(function (a, b) {
    return a.localeCompare(b, 'ko', { numeric: true });
  });
}

/* ============================================================================
 * 5. 설정 · 반 · 명단 · 수행활동 핸들러
 * ============================================================================ */

function handleGetBootstrap_() {
  ensureCoreSheets_();
  let classes = listExistingClasses_();
  if (classes.length === 0) {
    classes = ensureDefaultClasses_();
  }
  const settings = readSettingsMap_();
  return {
    ok: true,
    defaultClass: APP_CONFIG.DEFAULT_CLASS,
    classes: classes,
    areas: APP_CONFIG.VALID_AREAS,
    levels: APP_CONFIG.VALID_LEVELS,
    providers: getProviderAvailability_(),
    settings: {
      schoolYear: settings.schoolYear || String(new Date().getFullYear()),
      defaultProvider: settings.defaultProvider || 'gemini',
      snuGuideline: settings.snuGuideline || '',
      donggukGuideline: settings.donggukGuideline || '',
      customGuideline: settings.customGuideline || ''
    }
  };
}

function handleSaveSettings_(payload) {
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const s = payload.settings || {};
    if (s.schoolYear !== undefined) writeSetting_('schoolYear', String(s.schoolYear).trim());
    if (s.defaultProvider !== undefined && APP_CONFIG.VALID_PROVIDERS.indexOf(s.defaultProvider) !== -1) {
      writeSetting_('defaultProvider', s.defaultProvider);
    }
    if (s.snuGuideline !== undefined) writeSetting_('snuGuideline', String(s.snuGuideline));
    if (s.donggukGuideline !== undefined) writeSetting_('donggukGuideline', String(s.donggukGuideline));
    if (s.customGuideline !== undefined) writeSetting_('customGuideline', String(s.customGuideline));
    appendAuditLog_('SAVE_SETTINGS', '-', 'OK', 'Guidelines/settings updated');
    return { ok: true };
  } finally {
    lock.releaseLock();
  }
}

function handleCreateClass_(payload) {
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const c = sanitizeClassName_(payload.className);
    ensureClassSheets_(c);
    const classes = listExistingClasses_();
    if (classes.indexOf(c) === -1) classes.push(c);
    classes.sort(function (a, b) { return a.localeCompare(b, 'ko', { numeric: true }); });
    writeSetting_('classesJson', JSON.stringify(classes));
    appendAuditLog_('CREATE_CLASS', c, 'OK', 'Class sheets initialized');
    return { ok: true, className: c, classes: classes };
  } finally {
    lock.releaseLock();
  }
}

function handleGetClassData_(payload) {
  const c = sanitizeClassName_(payload.className);
  const bundle = ensureClassSheets_(c);
  return {
    ok: true,
    className: c,
    roster: readRosterSheet_(bundle.roster),
    entries: readEntriesSheet_(bundle.entries),
    drafts: readDraftsSheet_(bundle.drafts)
  };
}

function readRosterSheet_(sheet) {
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return [];
  const rows = sheet.getRange(2, 1, lastRow - 1, 4).getValues();
  const list = [];
  for (let i = 0; i < rows.length; i++) {
    const sid = String(rows[i][0] || '').trim();
    const name = String(rows[i][1] || '').trim();
    if (!sid && !name) continue;
    list.push({
      studentId: sid,
      name: name,
      career: String(rows[i][2] || '').trim(),
      updatedAt: String(rows[i][3] || '')
    });
  }
  list.sort(function (a, b) { return a.studentId.localeCompare(b.studentId, 'ko', { numeric: true }); });
  return list;
}

function readEntriesSheet_(sheet) {
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return [];
  const rows = sheet.getRange(2, 1, lastRow - 1, 8).getValues();
  const list = [];
  for (let i = 0; i < rows.length; i++) {
    const key = String(rows[i][0] || '').trim();
    if (!key) continue;
    list.push({
      entryKey: key,
      studentId: String(rows[i][1] || '').trim(),
      area: String(rows[i][2] || '').trim(),
      activityText: String(rows[i][3] || ''),
      level: String(rows[i][4] || '중중'),
      targetBytes: Number(rows[i][5]) || 900,
      searchFlag: String(rows[i][6] || '') === 'Y',
      updatedAt: String(rows[i][7] || '')
    });
  }
  return list;
}

function readDraftsSheet_(sheet) {
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return [];
  const rows = sheet.getRange(2, 1, lastRow - 1, 13).getValues();
  const list = [];
  for (let i = 0; i < rows.length; i++) {
    const vid = String(rows[i][0] || '').trim();
    if (!vid) continue;
    list.push({
      versionId: vid,
      studentId: String(rows[i][1] || '').trim(),
      area: String(rows[i][2] || '').trim(),
      versionNum: Number(rows[i][3]) || 1,
      versionLabel: String(rows[i][4] || 'V1'),
      content: String(rows[i][5] || ''),
      byteCount: Number(rows[i][6]) || calcNeisBytes_(String(rows[i][5] || '')),
      level: String(rows[i][7] || '중중'),
      targetBytes: Number(rows[i][8]) || 900,
      provider: String(rows[i][9] || ''),
      model: String(rows[i][10] || ''),
      actionNote: String(rows[i][11] || ''),
      createdAt: String(rows[i][12] || '')
    });
  }
  list.sort(function (a, b) { return b.versionNum - a.versionNum; });
  return list;
}

function handleSaveRosterBulk_(payload) {
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const c = sanitizeClassName_(payload.className);
    const students = Array.isArray(payload.students) ? payload.students : [];
    const mode = payload.mode === 'replace' ? 'replace' : 'merge';
    const bundle = ensureClassSheets_(c);
    const sheet = bundle.roster;
    const nowIso = new Date().toISOString();

    const map = {};
    if (mode === 'merge') {
      const existing = readRosterSheet_(sheet);
      for (let i = 0; i < existing.length; i++) {
        map[existing[i].studentId] = existing[i];
      }
    }

    for (let j = 0; j < students.length; j++) {
      const st = students[j];
      const sid = String(st.studentId || '').trim();
      const name = String(st.name || '').trim();
      if (!sid || !name) continue;
      const prev = map[sid];
      map[sid] = {
        studentId: sid,
        name: name,
        career: st.career !== undefined && String(st.career).trim() !== ''
          ? String(st.career).trim()
          : (prev ? prev.career : ''),
        updatedAt: nowIso
      };
    }

    const sorted = Object.keys(map)
      .map(function (k) { return map[k]; })
      .sort(function (a, b) { return a.studentId.localeCompare(b.studentId, 'ko', { numeric: true }); });

    if (sheet.getLastRow() > 1) {
      sheet.getRange(2, 1, sheet.getLastRow() - 1, 4).clearContent();
    }
    if (sorted.length > 0) {
      const values = sorted.map(function (s) {
        return [safeCell_(s.studentId), safeCell_(s.name), safeCell_(s.career), s.updatedAt];
      });
      sheet.getRange(2, 1, values.length, 4).setValues(values);
    }

    appendAuditLog_('SAVE_ROSTER_BULK', c, 'OK', 'Count=' + sorted.length + ', mode=' + mode);
    return { ok: true, roster: sorted };
  } finally {
    lock.releaseLock();
  }
}

function handleUpsertStudent_(payload) {
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const c = sanitizeClassName_(payload.className);
    const sid = String(payload.studentId || '').trim();
    const name = String(payload.name || '').trim();
    const career = String(payload.career || '').trim();
    if (!sid || !name) {
      return { ok: false, error: '학번과 이름을 모두 입력해 주세요.' };
    }
    const bundle = ensureClassSheets_(c);
    const sheet = bundle.roster;
    const nowIso = new Date().toISOString();
    const lastRow = sheet.getLastRow();
    let updated = false;

    if (lastRow >= 2) {
      const ids = sheet.getRange(2, 1, lastRow - 1, 1).getValues();
      for (let i = 0; i < ids.length; i++) {
        if (String(ids[i][0]).trim() === sid) {
          sheet.getRange(i + 2, 1, 1, 4).setValues([[safeCell_(sid), safeCell_(name), safeCell_(career), nowIso]]);
          updated = true;
          break;
        }
      }
    }
    if (!updated) {
      sheet.appendRow([safeCell_(sid), safeCell_(name), safeCell_(career), nowIso]);
    }
    appendAuditLog_('UPSERT_STUDENT', c, 'OK', updated ? 'Updated' : 'Inserted');
    return { ok: true, roster: readRosterSheet_(sheet) };
  } finally {
    lock.releaseLock();
  }
}

function handleDeleteStudent_(payload) {
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const c = sanitizeClassName_(payload.className);
    const sid = String(payload.studentId || '').trim();
    if (!sid) return { ok: false, error: '학번이 필요합니다.' };
    const bundle = ensureClassSheets_(c);
    const sheet = bundle.roster;
    const lastRow = sheet.getLastRow();
    if (lastRow >= 2) {
      const ids = sheet.getRange(2, 1, lastRow - 1, 1).getValues();
      for (let i = ids.length - 1; i >= 0; i--) {
        if (String(ids[i][0]).trim() === sid) {
          sheet.deleteRow(i + 2);
        }
      }
    }
    appendAuditLog_('DELETE_STUDENT', c, 'OK', 'Student removed from roster');
    return { ok: true, roster: readRosterSheet_(sheet) };
  } finally {
    lock.releaseLock();
  }
}

function handleSaveEntry_(payload) {
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const c = sanitizeClassName_(payload.className);
    const sid = String(payload.studentId || '').trim();
    const area = validateArea_(payload.area);
    const level = validateLevel_(payload.level);
    const activityText = String(payload.activityText || '');
    const targetBytes = sanitizeTargetBytes_(payload.targetBytes);

    if (!sid) return { ok: false, error: '학생을 선택해 주세요.' };
    const bundle = ensureClassSheets_(c);
    const searchDiag = detectSearchDependency_(activityText);
    const entry = upsertEntryRow_(bundle.entries, {
      studentId: sid,
      area: area,
      activityText: activityText,
      level: level,
      targetBytes: targetBytes,
      searchFlag: searchDiag.warning
    });

    appendAuditLog_('SAVE_ENTRY', c, 'OK', 'Area=' + area);
    return { ok: true, entry: entry, searchDiagnostics: searchDiag };
  } finally {
    lock.releaseLock();
  }
}

function upsertEntryRow_(sheet, data) {
  const entryKey = data.studentId + '::' + data.area;
  const nowIso = new Date().toISOString();
  const rowArr = [
    safeCell_(entryKey),
    safeCell_(data.studentId),
    safeCell_(data.area),
    safeCell_(data.activityText),
    safeCell_(data.level),
    Number(data.targetBytes) || 900,
    data.searchFlag ? 'Y' : 'N',
    nowIso
  ];
  const lastRow = sheet.getLastRow();
  let updated = false;
  if (lastRow >= 2) {
    const keys = sheet.getRange(2, 1, lastRow - 1, 1).getValues();
    for (let i = 0; i < keys.length; i++) {
      if (String(keys[i][0]).trim() === entryKey) {
        sheet.getRange(i + 2, 1, 1, 8).setValues([rowArr]);
        updated = true;
        break;
      }
    }
  }
  if (!updated) {
    sheet.appendRow(rowArr);
  }
  return {
    entryKey: entryKey,
    studentId: data.studentId,
    area: data.area,
    activityText: data.activityText,
    level: data.level,
    targetBytes: Number(data.targetBytes) || 900,
    searchFlag: Boolean(data.searchFlag),
    updatedAt: nowIso
  };
}

/* ============================================================================
 * 6. 세특 생성 · 7개 수정 버튼 & 자유 피드백 · 버전 저장/삭제
 * ============================================================================ */

function handleGenerateDraft_(payload) {
  const c = sanitizeClassName_(payload.className);
  const sid = String(payload.studentId || '').trim();
  const area = validateArea_(payload.area);
  const level = validateLevel_(payload.level);
  const targetBytes = sanitizeTargetBytes_(payload.targetBytes);
  const activityText = String(payload.activityText || '').trim();
  const provider = validateProvider_(payload.provider);

  if (!sid) return { ok: false, error: '학생을 선택해 주세요.' };
  if (!activityText) return { ok: false, error: '수행활동 내용을 입력해 주세요.' };

  const bundle = ensureClassSheets_(c);
  const settings = readSettingsMap_();
  const roster = readRosterSheet_(bundle.roster);
  const student = roster.filter(function (s) { return s.studentId === sid; })[0] || { studentId: sid, name: '', career: '' };
  const career = payload.career !== undefined ? String(payload.career).trim() : student.career;
  const allDrafts = readDraftsSheet_(bundle.drafts);
  const otherAreaDrafts = getLatestOtherAreaDrafts_(allDrafts, sid, area);

  // 수행활동 자동 저장
  const searchDiag = detectSearchDependency_(activityText);
  const lockSave = LockService.getScriptLock();
  lockSave.waitLock(15000);
  try {
    upsertEntryRow_(bundle.entries, {
      studentId: sid,
      area: area,
      activityText: activityText,
      level: level,
      targetBytes: targetBytes,
      searchFlag: searchDiag.warning
    });
  } finally {
    lockSave.releaseLock();
  }

  const prompts = buildGeneratePrompts_({
    area: area,
    level: level,
    targetBytes: targetBytes,
    activityText: activityText,
    career: career,
    settings: settings,
    otherAreaDrafts: otherAreaDrafts
  });

  const llmResult = callLlmProvider_(provider, prompts.systemPrompt, prompts.userPrompt);
  const cleanText = normalizeGeneratedDraft_(llmResult.text);

  const savedVersion = appendDraftVersion_(c, {
    studentId: sid,
    area: area,
    content: cleanText,
    level: level,
    targetBytes: targetBytes,
    provider: llmResult.provider,
    model: llmResult.model,
    actionNote: '최초 생성'
  });

  const diagnostics = buildDraftDiagnostics_(cleanText, activityText, career, otherAreaDrafts);
  appendAuditLog_('GENERATE_DRAFT', c, 'OK', 'Area=' + area + ', Provider=' + llmResult.provider);

  return {
    ok: true,
    draft: savedVersion,
    diagnostics: diagnostics
  };
}

function handleReviseDraft_(payload) {
  const c = sanitizeClassName_(payload.className);
  const sid = String(payload.studentId || '').trim();
  const area = validateArea_(payload.area);
  const level = validateLevel_(payload.level);
  const targetBytes = sanitizeTargetBytes_(payload.targetBytes);
  const currentDraft = String(payload.currentDraft || '').trim();
  const activityText = String(payload.activityText || '').trim();
  const presetKey = String(payload.presetKey || '').trim();
  const freeFeedback = String(payload.freeFeedback || '').trim();
  const provider = validateProvider_(payload.provider);

  if (!sid) return { ok: false, error: '학생을 선택해 주세요.' };
  if (!currentDraft) return { ok: false, error: '수정할 세특 초안이 비어 있습니다.' };
  if (!presetKey && !freeFeedback) {
    return { ok: false, error: '수정 버튼을 선택하거나 자유 피드백을 입력해 주세요.' };
  }

  const preset = presetKey ? REVISION_PRESETS[presetKey] : null;
  if (presetKey && !preset) {
    return { ok: false, error: '유효하지 않은 수정 명령입니다.' };
  }

  const bundle = ensureClassSheets_(c);
  const settings = readSettingsMap_();
  const roster = readRosterSheet_(bundle.roster);
  const student = roster.filter(function (s) { return s.studentId === sid; })[0] || { studentId: sid, name: '', career: '' };
  const career = payload.career !== undefined ? String(payload.career).trim() : student.career;
  const allDrafts = readDraftsSheet_(bundle.drafts);
  const otherAreaDrafts = getLatestOtherAreaDrafts_(allDrafts, sid, area);

  // 늘려줘/줄여줘/수준 조정 시 목표 참고치 조정
  let effectiveTarget = targetBytes;
  if (presetKey === 'expand') effectiveTarget = Math.min(1800, Math.round(targetBytes * 1.2));
  if (presetKey === 'shorten') effectiveTarget = Math.max(240, Math.round(targetBytes * 0.8));

  const prompts = buildRevisePrompts_({
    area: area,
    level: level,
    targetBytes: effectiveTarget,
    currentDraft: currentDraft,
    activityText: activityText,
    career: career,
    preset: preset,
    freeFeedback: freeFeedback,
    settings: settings,
    otherAreaDrafts: otherAreaDrafts
  });

  const llmResult = callLlmProvider_(provider, prompts.systemPrompt, prompts.userPrompt);
  const cleanText = normalizeGeneratedDraft_(llmResult.text);

  const actionLabel = preset
    ? ('수정: ' + preset.label + (freeFeedback ? ' + 피드백' : ''))
    : '수정: 자유 피드백';

  const savedVersion = appendDraftVersion_(c, {
    studentId: sid,
    area: area,
    content: cleanText,
    level: level,
    targetBytes: targetBytes,
    provider: llmResult.provider,
    model: llmResult.model,
    actionNote: actionLabel
  });

  const diagnostics = buildDraftDiagnostics_(cleanText, activityText, career, otherAreaDrafts);
  appendAuditLog_('REVISE_DRAFT', c, 'OK', 'Area=' + area + ', Preset=' + (presetKey || 'free'));

  return {
    ok: true,
    draft: savedVersion,
    diagnostics: diagnostics
  };
}

function handleSaveManualDraft_(payload) {
  const c = sanitizeClassName_(payload.className);
  const sid = String(payload.studentId || '').trim();
  const area = validateArea_(payload.area);
  const level = validateLevel_(payload.level);
  const targetBytes = sanitizeTargetBytes_(payload.targetBytes);
  const content = String(payload.content || '').trim();
  const activityText = String(payload.activityText || '');

  if (!sid || !content) {
    return { ok: false, error: '학생과 저장할 초안 내용을 확인해 주세요.' };
  }

  const bundle = ensureClassSheets_(c);
  const roster = readRosterSheet_(bundle.roster);
  const student = roster.filter(function (s) { return s.studentId === sid; })[0] || { career: '' };
  const career = payload.career !== undefined ? String(payload.career).trim() : student.career;
  const allDrafts = readDraftsSheet_(bundle.drafts);
  const otherAreaDrafts = getLatestOtherAreaDrafts_(allDrafts, sid, area);

  const savedVersion = appendDraftVersion_(c, {
    studentId: sid,
    area: area,
    content: content,
    level: level,
    targetBytes: targetBytes,
    provider: 'manual',
    model: 'teacher-edit',
    actionNote: String(payload.actionNote || '직접 편집 저장').slice(0, 60)
  });

  const diagnostics = buildDraftDiagnostics_(content, activityText, career, otherAreaDrafts);
  appendAuditLog_('SAVE_MANUAL_DRAFT', c, 'OK', 'Area=' + area);

  return {
    ok: true,
    draft: savedVersion,
    diagnostics: diagnostics
  };
}

function handleDeleteDraftVersion_(payload) {
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const c = sanitizeClassName_(payload.className);
    const versionId = String(payload.versionId || '').trim();
    if (!versionId) return { ok: false, error: '삭제할 버전 ID가 필요합니다.' };

    const bundle = ensureClassSheets_(c);
    const sheet = bundle.drafts;
    const lastRow = sheet.getLastRow();
    let deleted = false;
    if (lastRow >= 2) {
      const ids = sheet.getRange(2, 1, lastRow - 1, 1).getValues();
      for (let i = ids.length - 1; i >= 0; i--) {
        if (String(ids[i][0]).trim() === versionId) {
          sheet.deleteRow(i + 2);
          deleted = true;
          break;
        }
      }
    }
    if (!deleted) {
      return { ok: false, error: '해당 버전을 찾을 수 없습니다.' };
    }
    appendAuditLog_('DELETE_DRAFT_VERSION', c, 'OK', 'Version deleted');
    return { ok: true, versionId: versionId };
  } finally {
    lock.releaseLock();
  }
}

function appendDraftVersion_(className, info) {
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const bundle = ensureClassSheets_(className);
    const sheet = bundle.drafts;
    const existing = readDraftsSheet_(sheet);
    let maxNum = 0;
    for (let i = 0; i < existing.length; i++) {
      if (existing[i].studentId === info.studentId && existing[i].area === info.area) {
        if (existing[i].versionNum > maxNum) maxNum = existing[i].versionNum;
      }
    }
    const nextNum = maxNum + 1;
    const versionLabel = 'V' + nextNum;
    const versionId = Utilities.getUuid();
    const byteCount = calcNeisBytes_(info.content);
    const createdAt = new Date().toISOString();

    sheet.appendRow([
      versionId,
      safeCell_(info.studentId),
      safeCell_(info.area),
      nextNum,
      versionLabel,
      safeCell_(info.content),
      byteCount,
      safeCell_(info.level),
      Number(info.targetBytes) || 900,
      safeCell_(info.provider),
      safeCell_(info.model),
      safeCell_(info.actionNote),
      createdAt
    ]);

    return {
      versionId: versionId,
      studentId: info.studentId,
      area: info.area,
      versionNum: nextNum,
      versionLabel: versionLabel,
      content: info.content,
      byteCount: byteCount,
      level: info.level,
      targetBytes: Number(info.targetBytes) || 900,
      provider: info.provider,
      model: info.model,
      actionNote: info.actionNote,
      createdAt: createdAt
    };
  } finally {
    lock.releaseLock();
  }
}

function handleCheckDuplicates_(payload) {
  const c = sanitizeClassName_(payload.className);
  const sid = String(payload.studentId || '').trim();
  const area = validateArea_(payload.area);
  const text = String(payload.text || '');
  const activityText = String(payload.activityText || '');
  const career = String(payload.career || '');

  const bundle = ensureClassSheets_(c);
  const allDrafts = readDraftsSheet_(bundle.drafts);
  const otherAreaDrafts = getLatestOtherAreaDrafts_(allDrafts, sid, area);
  const diagnostics = buildDraftDiagnostics_(text, activityText, career, otherAreaDrafts);

  return { ok: true, diagnostics: diagnostics };
}

/* ============================================================================
 * 7. 프롬프트 구성 및 멀티 LLM 라우팅 (Gemini 기본 / Claude / ChatGPT)
 * ============================================================================ */

function buildGuidelineBlock_(settings) {
  const parts = [];
  if (settings.snuGuideline && settings.snuGuideline.trim()) {
    parts.push('### [최우선 기준 1] 교사가 입력한 서울대학교 세특 평가 기준 원문\n' + settings.snuGuideline.trim());
  }
  if (settings.donggukGuideline && settings.donggukGuideline.trim()) {
    parts.push('### [최우선 기준 2] 교사가 입력한 동국대학교 세특 평가 기준 원문\n' + settings.donggukGuideline.trim());
  }
  if (settings.customGuideline && settings.customGuideline.trim()) {
    parts.push('### [추가 기준] 학교·교사 자체 작성 지침\n' + settings.customGuideline.trim());
  }
  if (parts.length === 0) {
    return '※ 교사가 별도 대학 기준 원문을 아직 입력하지 않았음. 학생의 직접 실행·관찰 근거 중심의 진정성 있는 서술 원칙을 준수할 것.';
  }
  return parts.join('\n\n');
}

function buildGeneratePrompts_(ctx) {
  const guidelineBlock = buildGuidelineBlock_(ctx.settings);
  const curriculumContext = CURRICULUM_2022_CONTEXT[ctx.area] || '';
  const levelRubric = LEVEL_RUBRICS[ctx.level] || '';

  const otherAreaSummary = ctx.otherAreaDrafts.length > 0
    ? ctx.otherAreaDrafts.map(function (d) {
        return '- [' + d.area + ']: ' + d.content.slice(0, 260);
      }).join('\n')
    : '없음';

  const careerInstruction = ctx.career
    ? '학생 진로 참고 메모: "' + ctx.career + '"\n'
      + '※ 엄격 준수: 위 진로와 관련된 직접적인 직업명(예: 의사, 개발자, 교사 등)이나 대학 학과명(예: 의예과, 컴퓨터공학과 등)을 본문에 절대 직접 표기하지 말 것. '
      + '오직 해당 분야에 어울리는 문제 해결 시각, 사고방식, 탐구 맥락으로만 은근하고 자연스럽게 녹여낼 것.'
    : '학생 진로 메모 없음 (진로 내용을 억지로 추측하여 넣지 말 것).';

  const systemPrompt = [
    '너는 대한민국 고등학교 교사의 NEIS 학교생활기록부(세부능력 및 특기사항, 창의적 체험활동, 행동특성 및 종합의견) 작성을 돕는 전문 작성 보조가이다.',
    '',
    '## 최우선 반영 기준 (교사 입력 원문 우선)',
    guidelineBlock,
    '',
    '## 절대 준수 작성 원칙',
    '1. [명사형 종결 어미 필수] 모든 문장은 NEIS 기재 표준인 명사형 종결 어미(~함., ~임., ~보임., ~드러냄., ~탐구함., ~해결함. 등)로 끝맺어라. (~다., ~습니다., ~요. 금지)',
    '2. [생생한 실행·관찰 톤] 학생이 실제로 계산·증명·실험·구현·측정·비교·토론·관찰한 구체적 과정이 살아 있는 생생한 톤으로 작성하라. 근거 없는 추상적 칭찬(성실함, 우수함 등)을 피하고, 입력에 없는 허위 사실을 절대 날조하지 마라.',
    '3. [진로 은근 반영] 진로 정보가 있더라도 직접적 직업명·학과명·특정 대학명·공인어학성적·교외수상 등은 절대 표기하지 마라.',
    '4. [NEIS 바이트 기준] 한글 1자 = 3바이트, 영문/숫자/공백 = 1바이트 기준으로 목표 바이트(' + ctx.targetBytes + '바이트)에 근접하되, 문장이 자연스럽게 완결되도록 앞뒤 약 10~15% 범위 내에서 유연하게 작성하라.',
    '5. [중복 회피] 동일 학생의 타 영역 기재 내용과 소재·표현이 중복되지 않게 차별화하라.',
    '6. [출력 형식] 제목, 번호, 불릿, 글자수 안내, 해설 없이 오직 NEIS에 바로 붙여넣을 수 있는 단일 문단 완성 본문 텍스트만 출력하라.'
  ].join('\n');

  const userPrompt = [
    '[작성 영역] ' + ctx.area,
    '[2022 개정 교육과정 맥락] ' + curriculumContext,
    '[성취/활동 수준 (7단계)] ' + ctx.level + ' — ' + levelRubric,
    '[목표 분량] 약 ' + ctx.targetBytes + '바이트 (한글 3바이트 기준, 자연스러운 증감 허용)',
    '',
    '[진로 반영 지침]',
    careerInstruction,
    '',
    '[동일 학생 타 영역 기작성 내용 (중복 방지 참고)]',
    otherAreaSummary,
    '',
    '[교사가 관찰·입력한 학생 수행활동 원문]',
    ctx.activityText,
    '',
    '위 원문을 바탕으로 NEIS 기재용 완성 본문만 작성하라.'
  ].join('\n');

  return { systemPrompt: systemPrompt, userPrompt: userPrompt };
}

function buildRevisePrompts_(ctx) {
  const guidelineBlock = buildGuidelineBlock_(ctx.settings);
  const curriculumContext = CURRICULUM_2022_CONTEXT[ctx.area] || '';
  const levelRubric = LEVEL_RUBRICS[ctx.level] || '';

  const otherAreaSummary = ctx.otherAreaDrafts.length > 0
    ? ctx.otherAreaDrafts.map(function (d) {
        return '- [' + d.area + ']: ' + d.content.slice(0, 220);
      }).join('\n')
    : '없음';

  const directives = [];
  if (ctx.preset) {
    directives.push('[선택 수정 명령: ' + ctx.preset.label + '] ' + ctx.preset.instruction);
  }
  if (ctx.freeFeedback) {
    directives.push('[교사 자유 피드백] ' + ctx.freeFeedback);
  }

  const systemPrompt = [
    '너는 대한민국 고등학교 교사의 NEIS 생활기록부 초안을 정밀하게 다듬는 전문 편집 보조가이다.',
    '',
    '## 최우선 반영 기준 (교사 입력 원문 우선)',
    guidelineBlock,
    '',
    '## 수정 필수 규칙',
    '1. 모든 문장은 반드시 NEIS 표준 명사형 종결 어미(~함., ~임., ~보임., ~드러냄. 등)를 유지하라.',
    '2. 학생이 직접 실행하고 관찰한 사실이 살아 있는 생생한 서술 톤을 유지하고, 없는 사실을 창작하지 마라.',
    '3. 진로 정보가 있더라도 직접적인 직업명·학과명은 절대 문장에 노출하지 마라.',
    '4. 동일 학생의 타 영역 내용과 문장·소재가 겹치지 않게 하라.',
    '5. 수정 설명이나 따옴표 없이 수정 완료된 단일 문단 본문 텍스트만 출력하라.'
  ].join('\n');

  const userPrompt = [
    '[작성 영역] ' + ctx.area + ' (' + curriculumContext + ')',
    '[기준 수준] ' + ctx.level + ' — ' + levelRubric,
    '[참고 목표 분량] 약 ' + ctx.targetBytes + '바이트 (한글 3바이트 기준, 자연스러운 증감 허용)',
    ctx.career ? ('[진로 참고(직접 표기 금지)] ' + ctx.career) : '[진로 참고] 없음',
    '',
    '[타 영역 기작성 내용 (중복 회피)]',
    otherAreaSummary,
    '',
    ctx.activityText ? ('[원본 수행활동 기록]\n' + ctx.activityText + '\n') : '',
    '[현재 세특 초안]',
    ctx.currentDraft,
    '',
    '[수정 요청 사항]',
    directives.join('\n'),
    '',
    '위 수정 요청을 충실히 반영한 완성 본문만 출력하라.'
  ].join('\n');

  return { systemPrompt: systemPrompt, userPrompt: userPrompt };
}

function callLlmProvider_(provider, systemPrompt, userPrompt) {
  const props = PropertiesService.getScriptProperties();

  if (provider === 'gemini') {
    const apiKey = props.getProperty('GEMINI_API_KEY');
    if (!apiKey) throw new Error('ScriptProperties에 GEMINI_API_KEY가 설정되지 않았습니다.');
    const model = props.getProperty('GEMINI_MODEL') || APP_CONFIG.DEFAULT_MODELS.gemini;
    const url = 'https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(model) + ':generateContent';
    const res = UrlFetchApp.fetch(url, {
      method: 'post',
      contentType: 'application/json',
      headers: { 'x-goog-api-key': apiKey },
      payload: JSON.stringify({
        systemInstruction: { parts: [{ text: systemPrompt }] },
        contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
        generationConfig: { temperature: 0.45, maxOutputTokens: 2048 }
      }),
      muteHttpExceptions: true
    });
    const code = res.getResponseCode();
    const body = JSON.parse(res.getContentText() || '{}');
    if (code < 200 || code >= 300) {
      throw new Error('Gemini API 호출 실패 (HTTP ' + code + '): ' + (body.error && body.error.message ? body.error.message : '응답 오류'));
    }
    const text = body.candidates && body.candidates[0] && body.candidates[0].content && body.candidates[0].content.parts
      ? body.candidates[0].content.parts.map(function (p) { return p.text || ''; }).join('')
      : '';
    if (!text.trim()) throw new Error('Gemini API에서 빈 응답이 반환되었습니다.');
    return { provider: 'gemini', model: model, text: text };
  }

  if (provider === 'claude') {
    const apiKey = props.getProperty('CLAUDE_API_KEY');
    if (!apiKey) throw new Error('ScriptProperties에 CLAUDE_API_KEY가 설정되지 않았습니다.');
    const model = props.getProperty('CLAUDE_MODEL') || APP_CONFIG.DEFAULT_MODELS.claude;
    const res = UrlFetchApp.fetch('https://api.anthropic.com/v1/messages', {
      method: 'post',
      contentType: 'application/json',
      headers: {
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01'
      },
      payload: JSON.stringify({
        model: model,
        max_tokens: 2048,
        temperature: 0.45,
        system: systemPrompt,
        messages: [{ role: 'user', content: userPrompt }]
      }),
      muteHttpExceptions: true
    });
    const code = res.getResponseCode();
    const body = JSON.parse(res.getContentText() || '{}');
    if (code < 200 || code >= 300) {
      throw new Error('Claude API 호출 실패 (HTTP ' + code + '): ' + (body.error && body.error.message ? body.error.message : '응답 오류'));
    }
    const text = Array.isArray(body.content)
      ? body.content.map(function (c) { return c.type === 'text' ? c.text : ''; }).join('')
      : '';
    if (!text.trim()) throw new Error('Claude API에서 빈 응답이 반환되었습니다.');
    return { provider: 'claude', model: model, text: text };
  }

  if (provider === 'openai') {
    const apiKey = props.getProperty('OPENAI_API_KEY');
    if (!apiKey) throw new Error('ScriptProperties에 OPENAI_API_KEY가 설정되지 않았습니다.');
    const model = props.getProperty('OPENAI_MODEL') || APP_CONFIG.DEFAULT_MODELS.openai;
    const res = UrlFetchApp.fetch('https://api.openai.com/v1/chat/completions', {
      method: 'post',
      contentType: 'application/json',
      headers: { Authorization: 'Bearer ' + apiKey },
      payload: JSON.stringify({
        model: model,
        temperature: 0.45,
        max_tokens: 2048,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt }
        ]
      }),
      muteHttpExceptions: true
    });
    const code = res.getResponseCode();
    const body = JSON.parse(res.getContentText() || '{}');
    if (code < 200 || code >= 300) {
      throw new Error('ChatGPT API 호출 실패 (HTTP ' + code + '): ' + (body.error && body.error.message ? body.error.message : '응답 오류'));
    }
    const text = body.choices && body.choices[0] && body.choices[0].message
      ? String(body.choices[0].message.content || '')
      : '';
    if (!text.trim()) throw new Error('ChatGPT API에서 빈 응답이 반환되었습니다.');
    return { provider: 'openai', model: model, text: text };
  }

  throw new Error('지원하지 않는 LLM 공급자입니다.');
}

function normalizeGeneratedDraft_(raw) {
  return String(raw || '')
    .replace(/^```[\s\S]*?\n/, '')
    .replace(/```$/g, '')
    .replace(/\r\n/g, '\n')
    .replace(/\n{2,}/g, ' ')
    .replace(/\n/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/* ============================================================================
 * 8. NEIS 바이트 계산 · 검색 의존 탐지 · 진로 직접노출 검사 · 중복 검사
 * ============================================================================ */

function calcNeisBytes_(str) {
  const normalized = String(str || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  let bytes = 0;
  for (let i = 0; i < normalized.length; i++) {
    const code = normalized.charCodeAt(i);
    if (code === 10) {
      bytes += 2; // NEIS 줄바꿈 2바이트
    } else if (code <= 127) {
      bytes += 1;
    } else {
      bytes += 3; // 한글 및 멀티바이트 문자 3바이트
    }
  }
  return bytes;
}

function detectSearchDependency_(text) {
  const src = String(text || '');
  const searchPatterns = [
    '검색', '인터넷', '구글', '네이버', '위키', '블로그', '유튜브', '기사',
    '자료 조사', '자료조사', '자료 수집', '자료수집', '찾아봄', '찾아보', '알아봄',
    '알아보', '정리함', '요약함', 'GPT', 'ChatGPT', '챗GPT', 'AI에게', 'AI로'
  ];
  const actionPatterns = [
    '직접', '실험', '구현', '코딩', '작성', '증명', '유도', '측정', '관찰',
    '제작', '설계', '모델링', '시뮬레이션', '비교 분석', '검증', '산출', '토론', '발표', '도출'
  ];
  const searchHits = [];
  const actionHits = [];
  for (let i = 0; i < searchPatterns.length; i++) {
    if (src.toLowerCase().indexOf(searchPatterns[i].toLowerCase()) !== -1) {
      searchHits.push(searchPatterns[i]);
    }
  }
  for (let j = 0; j < actionPatterns.length; j++) {
    if (src.indexOf(actionPatterns[j]) !== -1) {
      actionHits.push(actionPatterns[j]);
    }
  }
  const warning = searchHits.length >= 2 || (searchHits.length >= 1 && actionHits.length === 0);
  return {
    warning: warning,
    searchHits: searchHits,
    actionHits: actionHits
  };
}

function detectCareerLeak_(draftText, career) {
  const c = String(career || '').trim();
  if (!c) return { warning: false, matchedTerms: [] };
  const terms = c.split(/[\s,\/·()]+/).filter(function (t) { return t.length >= 2; });
  const matched = [];
  for (let i = 0; i < terms.length; i++) {
    if (draftText.indexOf(terms[i]) !== -1) {
      matched.push(terms[i]);
    }
  }
  return { warning: matched.length > 0, matchedTerms: matched };
}

function splitSentences_(text) {
  return String(text || '')
    .replace(/([.!?])\s+/g, '$1\n')
    .split(/\n+/)
    .map(function (s) { return s.trim(); })
    .filter(function (s) { return s.length >= 8; });
}

function makeNgrams_(sentence, n) {
  const clean = String(sentence || '').replace(/[^가-힣a-zA-Z0-9]/g, '').toLowerCase();
  const set = {};
  if (clean.length < n) {
    if (clean) set[clean] = true;
    return set;
  }
  for (let i = 0; i <= clean.length - n; i++) {
    set[clean.slice(i, i + n)] = true;
  }
  return set;
}

function jaccardSimilarity_(setA, setB) {
  const keysA = Object.keys(setA);
  const keysB = Object.keys(setB);
  if (keysA.length === 0 || keysB.length === 0) return 0;
  let inter = 0;
  for (let i = 0; i < keysA.length; i++) {
    if (setB[keysA[i]]) inter++;
  }
  const union = keysA.length + keysB.length - inter;
  return union === 0 ? 0 : inter / union;
}

function getLatestOtherAreaDrafts_(allDrafts, studentId, currentArea) {
  const byArea = {};
  for (let i = 0; i < allDrafts.length; i++) {
    const d = allDrafts[i];
    if (d.studentId !== studentId || d.area === currentArea) continue;
    if (!byArea[d.area] || d.versionNum > byArea[d.area].versionNum) {
      byArea[d.area] = d;
    }
  }
  return Object.keys(byArea).map(function (k) { return byArea[k]; });
}

function buildDraftDiagnostics_(draftText, activityText, career, otherAreaDrafts) {
  const sentences = splitSentences_(draftText);
  const intraDuplicates = [];
  const crossAreaDuplicates = [];

  // 1) 문장 간 중복 검사
  for (let i = 0; i < sentences.length; i++) {
    const ngA = makeNgrams_(sentences[i], 3);
    for (let j = i + 1; j < sentences.length; j++) {
      const ngB = makeNgrams_(sentences[j], 3);
      const sim = jaccardSimilarity_(ngA, ngB);
      if (sim >= 0.42) {
        intraDuplicates.push({
          sentenceA: sentences[i],
          sentenceB: sentences[j],
          similarity: Math.round(sim * 100)
        });
      }
    }
  }

  // 2) 동일 학생 타 영역 간 중복 검사
  for (let k = 0; k < otherAreaDrafts.length; k++) {
    const other = otherAreaDrafts[k];
    const otherSentences = splitSentences_(other.content);
    for (let a = 0; a < sentences.length; a++) {
      const ngCur = makeNgrams_(sentences[a], 3);
      for (let b = 0; b < otherSentences.length; b++) {
        const ngOth = makeNgrams_(otherSentences[b], 3);
        const sim = jaccardSimilarity_(ngCur, ngOth);
        if (sim >= 0.38) {
          crossAreaDuplicates.push({
            area: other.area,
            versionLabel: other.versionLabel,
            similarity: Math.round(sim * 100),
            matchedCurrent: sentences[a],
            matchedOther: otherSentences[b]
          });
        }
      }
    }
  }

  // 3) 명사형 종결 어미 점검
  const nonNominalSentences = sentences.filter(function (s) {
    return /(습니다|입니다|한다|했다|이다|였다|해요|에요|어요|아요)[.!?]?$/.test(s);
  });

  return {
    byteCount: calcNeisBytes_(draftText),
    charCount: String(draftText || '').length,
    searchDependency: detectSearchDependency_(activityText + '\n' + draftText),
    careerLeak: detectCareerLeak_(draftText, career),
    nonNominalCount: nonNominalSentences.length,
    intraDuplicates: intraDuplicates.slice(0, 8),
    crossAreaDuplicates: crossAreaDuplicates.slice(0, 12)
  };
}

/* ============================================================================
 * 9. 입력값 검증 유틸리티
 * ============================================================================ */

function validateArea_(area) {
  const a = String(area || '').trim();
  if (APP_CONFIG.VALID_AREAS.indexOf(a) === -1) {
    throw new Error('유효하지 않은 영역입니다.');
  }
  return a;
}

function validateLevel_(level) {
  const l = String(level || '중중').trim();
  if (APP_CONFIG.VALID_LEVELS.indexOf(l) === -1) {
    throw new Error('유효하지 않은 7단계 수준입니다.');
  }
  return l;
}

function validateProvider_(provider) {
  const p = String(provider || 'gemini').trim().toLowerCase();
  if (APP_CONFIG.VALID_PROVIDERS.indexOf(p) === -1) {
    return 'gemini';
  }
  return p;
}

function sanitizeTargetBytes_(val) {
  const num = parseInt(val, 10);
  if (isNaN(num) || num < 150 || num > 3000) return 900;
  return num;
}
