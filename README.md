# 고등학교 생활기록부(세특·창체·행특) 작성 보조 시스템

- 기본 담당 반: **1반~6반 (총 6개 반 일괄 자동 생성)** — 반별 `Roster_<반>`, `Entries_<반>`, `Drafts_<반>` 총 18개 시트 + 공통 `Settings`, `AuditLog`
- `Code.gs`: Google Apps Script 백엔드 (PIN 해시 인증, 5회 잠금, 세션 토큰, 반별 시트 분리, Gemini/Claude/ChatGPT 라우팅, 버전 관리, 중복 검사)
- `index.html`: GitHub Pages / Vercel 배포용 단일 파일 고대비 반응형 프론트엔드

## ScriptProperties 필수 설정
- `TEACHER_PIN_SALT`: `neis_saeteuk_salt_2026_v1` (또는 `setTeacherPin()` 실행 시 자동 생성)
- `TEACHER_PIN_HASH`: `7bff745fc70db130d55e52900e0b15ebe4c574506aea98a88c98096391b4c627`
- `GEMINI_API_KEY`: Gemini API 키 (기본 모델)
- `CLAUDE_API_KEY`: *(선택)* Anthropic Claude API 키
- `OPENAI_API_KEY`: *(선택)* OpenAI ChatGPT API 키
- `GEMINI_MODEL` / `CLAUDE_MODEL` / `OPENAI_MODEL`: *(선택)* 기본 모델명 오버라이드
- `SESSION_TTL_MINUTES`: *(선택)* 세션 유효시간(분, 기본값 `240`)
