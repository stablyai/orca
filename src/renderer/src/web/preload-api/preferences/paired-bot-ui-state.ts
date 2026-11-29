import type { PersistedUIState } from '../../../../../shared/orca-profiles/persisted-ui-state-types'
import { isPairingLocalCollapsedGroup } from '../../../../../shared/remote-runtime/pairing/pairing-local-ui-fields'

type BotUiKey = 'hideBotCreatedWorkspaces' | 'botSidebarView' | 'botSidebarFolders' | 'botChatFolds'
type BotUiState = { [K in BotUiKey]: PersistedUIState[K] }

/** The Bots section's view stays this device's own when a paired host's UI state merges in. */
export function pinnedBotUiState(local: PersistedUIState): BotUiState {
  return {
    hideBotCreatedWorkspaces: local.hideBotCreatedWorkspaces,
    botSidebarView: local.botSidebarView,
    botSidebarFolders: local.botSidebarFolders,
    botChatFolds: local.botChatFolds
  }
}

export function onlyBotSidebarFoldsChanged(
  previous: readonly string[],
  next: readonly string[]
): boolean {
  const previousKeys = new Set(previous)
  const nextKeys = new Set(next)
  const changed = [
    ...previous.filter((key) => !nextKeys.has(key)),
    ...next.filter((key) => !previousKeys.has(key))
  ]
  return changed.length > 0 && changed.every(isPairingLocalCollapsedGroup)
}
