import type { PersistedUIState } from '../../../../../shared/orca-profiles/persisted-ui-state-types'

type BotUiKey =
  | 'hideBotCreatedWorkspaces'
  | 'botSidebarView'
  | 'botSidebarFolders'
  | 'botsVisibleHostIds'
  | 'botChatFolds'
  | 'botGroupItemsEverywhere'
  | 'botChatMarks'
  | 'botItemActivityMarks'
  | 'activityMarkSeeds'
type BotUiState = { [K in BotUiKey]: PersistedUIState[K] }

/** The Bots section's view stays this device's own when a paired host's UI state merges in. */
export function pinnedBotUiState(local: PersistedUIState): BotUiState {
  return {
    hideBotCreatedWorkspaces: local.hideBotCreatedWorkspaces,
    botSidebarView: local.botSidebarView,
    botSidebarFolders: local.botSidebarFolders,
    botsVisibleHostIds: local.botsVisibleHostIds,
    botChatFolds: local.botChatFolds,
    botGroupItemsEverywhere: local.botGroupItemsEverywhere,
    botChatMarks: local.botChatMarks,
    botItemActivityMarks: local.botItemActivityMarks,
    activityMarkSeeds: local.activityMarkSeeds
  }
}
