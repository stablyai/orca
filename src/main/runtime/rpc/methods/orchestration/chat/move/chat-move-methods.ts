import { ORCHESTRATION_CHAT_MOVE_METHODS } from './chat-move'
import { ORCHESTRATION_CHAT_RESTORE_METHODS } from './chat-archive-restore'
import { ORCHESTRATION_CHAT_SEAL_METHODS } from './chat-archive-seal'
import { ORCHESTRATION_CHAT_SETTLE_METHODS } from './chat-archive-settle'

/** Moving a Claude or Codex chat to another host: the coordinator, source and target halves. */
export const ORCHESTRATION_CHAT_MOVE_METHOD_GROUP = [
  ...ORCHESTRATION_CHAT_MOVE_METHODS,
  ...ORCHESTRATION_CHAT_SEAL_METHODS,
  ...ORCHESTRATION_CHAT_RESTORE_METHODS,
  ...ORCHESTRATION_CHAT_SETTLE_METHODS
]
