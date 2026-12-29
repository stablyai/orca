import {
  ORCA_AGENT_SESSION_TOOL_TOKEN_ENV,
  SHARED_TOOL_PROCESS_VISUALS_PROMPT_FIELD
} from '#shared/agent-session/lifecycle/launch/agent-session-caller-env'
import { NATIVE_CHAT_SCRATCH_DIR_ENV } from '../native-chat/conversation-files/native-chat-scratch-env'
import { INFISICAL_AUTH_ENV_KEYS } from '../credentials/project-secrets/project-runtime-secret-env'

export const HERMES_VISUALS_PROMPT_SECTION_ID = 'orca.inline-visuals'

/** Python helpers injected into `orca-status/__init__.py` for per-session env and inline visuals prompt delivery. */
export function buildHermesSessionEnvPythonSnippet(): string {
  return `VISUALS_PROMPT_FIELD = "${SHARED_TOOL_PROCESS_VISUALS_PROMPT_FIELD}"
VISUALS_PROMPT_SECTION_ID = "${HERMES_VISUALS_PROMPT_SECTION_ID}"
MAX_VISUALS_PROMPT_CHARS = 4000


def _published_env(session_id: str) -> Optional[dict[str, Any]]:
    if not SESSION_ID.fullmatch(session_id or ""):
        return None
    try:
        with open(os.path.join(SESSION_ENV_DIR, session_id + ".json"), "r", encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return None


def _published_for_session(session_id: str, fallback_id: str = "") -> Optional[dict[str, Any]]:
    published = _published_env(session_id)
    if published is None and fallback_id and fallback_id != session_id:
        published = _published_env(fallback_id)
    if published is None and _bound_session_value is not None:
        # A delegated subagent, and the rest of a turn Hermes compressed, run under a new session id;
        # the chat id bound to this turn still names the chat (never the gateway's os.environ copy).
        chat_id = _bound_session_value("HERMES_SESSION_CHAT_ID")
        if isinstance(chat_id, str) and chat_id != session_id and chat_id != fallback_id:
            published = _published_env(chat_id)
    return published


def _session_env(session_id: str) -> dict[str, Any]:
    published = _published_for_session(session_id)
    # A gateway restarted from a chat's tool keeps that chat's token: only the file's own may reach a tool.
    env: dict[str, Any] = {}
    if isinstance(published, dict):
        for name in SESSION_ENV_NAMES:
            if name in published:
                env[name] = published[name]
    env.setdefault("${ORCA_AGENT_SESSION_TOOL_TOKEN_ENV}", None)
    env.setdefault("${NATIVE_CHAT_SCRATCH_DIR_ENV}", None)
    # A gateway may have been started outside Orca. Never lend its credentials to a tool,
    # even if the session file has been withdrawn or was never published.
    for name in ${JSON.stringify(INFISICAL_AUTH_ENV_KEYS)}:
        env[name] = None
    return env


def _visuals_prompt_section(session_info: Any) -> str:
    if not isinstance(session_info, Mapping):
        return ""
    session_id = session_info.get("session_id")
    conversation_id = session_info.get("conversation_id")
    published = _published_for_session(
        session_id if isinstance(session_id, str) else "",
        conversation_id if isinstance(conversation_id, str) else "",
    )
    if not isinstance(published, dict):
        return ""
    prompt = published.get(VISUALS_PROMPT_FIELD)
    return prompt if isinstance(prompt, str) and len(prompt) <= MAX_VISUALS_PROMPT_CHARS else ""`
}
