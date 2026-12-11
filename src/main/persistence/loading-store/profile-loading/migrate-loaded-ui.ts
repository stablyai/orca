import type { PersistedState } from '../../../../shared/orca-profiles/persisted-state-types'
import { moveChatReadMarksAtLoad } from '../../restoring-sessions/chat-read-mark-move-at-load'

export function migrateLoadedUI(loaded: PersistedState): PersistedState {
  const state = moveChatReadMarksAtLoad(loaded)
  const at = state.ui.chatCompletionBaselineAt
  return typeof at === 'number' && Number.isFinite(at) && at > 0
    ? state
    : { ...state, ui: { ...state.ui, chatCompletionBaselineAt: Date.now() } }
}
