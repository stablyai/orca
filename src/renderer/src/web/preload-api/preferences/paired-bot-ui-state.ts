import type { PersistedUIState } from '../../../../../shared/orca-profiles/persisted-ui-state-types'

type BotUiKey =
  | 'hideBotCreatedWorkspaces'
  | 'botSidebarView'
  | 'botsVisibleHostIds'
  | 'botChatFolds'
  | 'botShowAllWorkers'
  | 'botItemActivityMarks'
  | 'activityMarkSeeds'
type BotUiState = { [K in BotUiKey]: PersistedUIState[K] }

/** The Bots section's view stays this device's own when a paired host's UI state merges in. */
export function pinnedBotUiState(local: PersistedUIState): BotUiState {
  return {
    hideBotCreatedWorkspaces: local.hideBotCreatedWorkspaces,
    botSidebarView: local.botSidebarView,
    botsVisibleHostIds: local.botsVisibleHostIds,
    botChatFolds: local.botChatFolds,
    botShowAllWorkers: local.botShowAllWorkers,
    botItemActivityMarks: local.botItemActivityMarks,
    activityMarkSeeds: local.activityMarkSeeds
  }
}
