import type { PersistedUIState } from '../../../../../shared/orca-profiles/persisted-ui-state-types'

type BotUiKey =
  | 'hideBotCreatedWorkspaces'
  | 'botSidebarView'
  | 'botSidebarPinnedKeys'
  | 'botSidebarFolders'
  | 'botsVisibleHostIds'
  | 'botChatFolds'
  | 'botItemActivityMarks'
  | 'activityMarkSeeds'
type BotUiState = { [K in BotUiKey]: PersistedUIState[K] }

/** The Bots section's view stays this device's own when a paired host's UI state merges in. */
export function pinnedBotUiState(local: PersistedUIState): BotUiState {
  return {
    hideBotCreatedWorkspaces: local.hideBotCreatedWorkspaces,
    botSidebarView: local.botSidebarView,
    botSidebarPinnedKeys: local.botSidebarPinnedKeys,
    botSidebarFolders: local.botSidebarFolders,
    botsVisibleHostIds: local.botsVisibleHostIds,
    botChatFolds: local.botChatFolds,
    botItemActivityMarks: local.botItemActivityMarks,
    activityMarkSeeds: local.activityMarkSeeds
  }
}
