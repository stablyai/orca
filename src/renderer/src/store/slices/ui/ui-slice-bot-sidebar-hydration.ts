import type { PersistedUIState } from '../../../../../shared/orca-profiles/persisted-ui-state-types'
import { normalizeSidebarBotsHeight } from '../../../../../shared/sidebar-bots-height'
import {
  normalizeBotSidebarFolders,
  type BotSidebarFolders
} from '../../../../../shared/bots/bot-sidebar-folders'
import { botSidebarFoldersAfterHydration } from './bot-sidebar-folders-hydration'
import { normalizeBotSidebarView } from '../../../../../shared/bots/bot-sidebar-view'
import { normalizeBotChatFolds } from '../../../../../shared/bots/bot-chat-tree'
import type { BotItemActivityMark } from '../../../../../shared/bots/bot-item-activity-marks'
import { hydrateBotItemActivityMarks } from './bot-item-activity-marks-write'
import type { UISlice } from './ui-slice-contract'
import { hydrateAgentReadState } from './ui-slice-hydration-values'
import { withActivityMarkSeeds } from '../../../../../shared/agent-status/activity-marks/activity-mark-seeds'

// Why re-exported: hydration actions import both on one line, keeping that file within max-lines.
export { hydrateOneShotNoticesSeen, sanitizeTaskResumeState } from './ui-slice-hydration-values'

export function hydrateBotSidebarState(
  ui: PersistedUIState,
  localMarks: Record<string, BotItemActivityMark>,
  source: 'startup' | 'startup-fallback' | 'sync',
  localFolders: BotSidebarFolders
): Pick<
  UISlice,
  | 'hideBotCreatedWorkspaces'
  | 'botSidebarView'
  | 'botSidebarFolders'
  | 'botChatFolds'
  | 'botItemActivityMarks'
  | 'sidebarBotsHeight'
  | 'sidebarProjectsFirst'
> {
  return {
    hideBotCreatedWorkspaces: ui.hideBotCreatedWorkspaces !== false,
    botSidebarView: normalizeBotSidebarView(ui.botSidebarView),
    botSidebarFolders: botSidebarFoldersAfterHydration(
      source,
      normalizeBotSidebarFolders(ui.botSidebarFolders),
      localFolders
    ),
    botChatFolds: normalizeBotChatFolds(ui.botChatFolds),
    botItemActivityMarks: hydrateBotItemActivityMarks(ui.botItemActivityMarks, localMarks),
    sidebarBotsHeight: normalizeSidebarBotsHeight(ui.sidebarBotsHeight),
    sidebarProjectsFirst: ui.sidebarProjectsFirst === true
  }
}

/** Agents' read state with the bots sidebar's, so hydration stays one spread. */
export function hydrateReadAndBotState(
  ui: PersistedUIState,
  local: {
    botItemActivityMarks: Record<string, BotItemActivityMark>
    activityMarkSeeds: readonly string[]
    botSidebarFolders: BotSidebarFolders
  },
  source: 'startup' | 'startup-fallback' | 'sync'
) {
  return {
    ...hydrateAgentReadState(ui),
    ...hydrateBotSidebarState(ui, local.botItemActivityMarks, source, local.botSidebarFolders),
    // Seeds only grow: a broadcast from before this window's last seed write must not take it back.
    activityMarkSeeds: withActivityMarkSeeds(local.activityMarkSeeds, ui.activityMarkSeeds)
  }
}
