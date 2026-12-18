import type { PersistedUIState } from '../../../../../shared/orca-profiles/persisted-ui-state-types'
import type { PreloadApi } from '../../../../../preload/api-types'
import {
  isPairingLocalCollapsedGroup,
  omitPairingLocalUiFields,
  sharedCollapsedGroups
} from '../../../../../shared/remote-runtime/pairing/pairing-local-ui-fields'

type BotUiKey =
  | 'hideBotCreatedWorkspaces'
  | 'botSidebarView'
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
    botSidebarFolders: local.botSidebarFolders,
    botsVisibleHostIds: local.botsVisibleHostIds,
    botChatFolds: local.botChatFolds,
    botItemActivityMarks: local.botItemActivityMarks,
    activityMarkSeeds: local.activityMarkSeeds
  }
}

export function pairedHostUiUpdates(
  updates: Parameters<PreloadApi['ui']['set']>[0],
  previousFolds?: readonly string[]
) {
  const hostUpdates = omitPairingLocalUiFields(updates)
  if (updates.collapsedGroups) {
    if (
      previousFolds &&
      updates.groupBy === undefined &&
      onlyBotSidebarFoldsChanged(previousFolds, updates.collapsedGroups)
    ) {
      delete hostUpdates.collapsedGroups
    } else {
      hostUpdates.collapsedGroups = sharedCollapsedGroups(updates.collapsedGroups)
    }
  }
  return hostUpdates
}

function onlyBotSidebarFoldsChanged(previous: readonly string[], next: readonly string[]): boolean {
  const previousKeys = new Set(previous)
  const nextKeys = new Set(next)
  const changed = [
    ...previous.filter((key) => !nextKeys.has(key)),
    ...next.filter((key) => !previousKeys.has(key))
  ]
  return changed.length > 0 && changed.every(isPairingLocalCollapsedGroup)
}
