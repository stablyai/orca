import { STRUCTURED_AGENT_SESSION_DELETE_METHOD } from './structured-agent-session-delete-method'
import { STRUCTURED_AGENT_SESSION_MOVE_METHOD } from './structured-agent-session-move-method'

// The owner's edits of a whole chat: each holds every lane of the chat's /clear lineage.
export const ORCA_WHOLE_CHAT_METHODS = [
  STRUCTURED_AGENT_SESSION_DELETE_METHOD,
  STRUCTURED_AGENT_SESSION_MOVE_METHOD
]
