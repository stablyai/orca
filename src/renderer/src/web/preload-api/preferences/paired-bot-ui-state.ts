import type { PersistedUIState } from '#shared/orca-profiles/persisted-ui-state-types'

type BotUiKey =
  | 'hideBotCreatedWorkspaces'
  | 'botSidebarView'
  | 'botPageLayout'
  | 'botSidebarFolders'
  | 'botsVisibleHostIds'
  | 'botChatFolds'
  | 'botGroupItemsEverywhere'
  | 'botItemActivityMarks'
  | 'activityMarkSeeds'
type BotUiState = { [K in BotUiKey]: PersistedUIState[K] }

/** The Bots section's view stays this device's own when a paired host's UI state merges in. */
export function pinnedBotUiState(local: PersistedUIState): BotUiState {
  return {
    hideBotCreatedWorkspaces: local.hideBotCreatedWorkspaces,
    botSidebarView: local.botSidebarView,
    botPageLayout: local.botPageLayout,
    botSidebarFolders: local.botSidebarFolders,
    botsVisibleHostIds: local.botsVisibleHostIds,
    botChatFolds: local.botChatFolds,
    botGroupItemsEverywhere: local.botGroupItemsEverywhere,
    botItemActivityMarks: local.botItemActivityMarks,
    activityMarkSeeds: local.activityMarkSeeds
  }
}
