import type { PersistedUIState } from '../../../../../shared/orca-profiles/persisted-ui-state-types'
import { normalizeSidebarBotsHeight } from '../../../../../shared/sidebar-bots-height'
import { normalizeSidebarThreadsPosition } from '../../../../../shared/sidebar-section-order'
import {
  normalizeBotSidebarPinnedKeys,
  normalizeBotSidebarView
} from '../../../../../shared/bots/bot-sidebar-view'
import { preserveStringArrayIdentity } from './ui-slice-hydration-array-identity'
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
  localPinnedKeys: readonly string[] = []
): Pick<
  UISlice,
  | 'hideBotCreatedWorkspaces'
  | 'botSidebarView'
  | 'botSidebarPinnedKeys'
  | 'botChatFolds'
  | 'botItemActivityMarks'
  | 'sidebarBotsHeight'
  | 'sidebarThreadsHeight'
  | 'sidebarProjectsFirst'
  | 'sidebarThreadsPosition'
> {
  return {
    hideBotCreatedWorkspaces: ui.hideBotCreatedWorkspaces !== false,
    botSidebarView: normalizeBotSidebarView(ui.botSidebarView),
    botSidebarPinnedKeys: preserveStringArrayIdentity(
      localPinnedKeys,
      normalizeBotSidebarPinnedKeys(ui.botSidebarPinnedKeys)
    ),
    botChatFolds: normalizeBotChatFolds(ui.botChatFolds),
    botItemActivityMarks: hydrateBotItemActivityMarks(ui.botItemActivityMarks, localMarks),
    sidebarBotsHeight: normalizeSidebarBotsHeight(ui.sidebarBotsHeight),
    sidebarThreadsHeight: normalizeSidebarBotsHeight(ui.sidebarThreadsHeight),
    sidebarProjectsFirst: ui.sidebarProjectsFirst === true,
    sidebarThreadsPosition: normalizeSidebarThreadsPosition(ui.sidebarThreadsPosition)
  }
}

/** Agents' read state with the bots sidebar's, so hydration stays one spread. */
export function hydrateReadAndBotState(
  ui: PersistedUIState,
  local: Pick<UISlice, 'botItemActivityMarks' | 'activityMarkSeeds' | 'botSidebarPinnedKeys'>
) {
  return {
    ...hydrateAgentReadState(ui),
    ...hydrateBotSidebarState(ui, local.botItemActivityMarks, local.botSidebarPinnedKeys),
    // Seeds only grow: a broadcast from before this window's last seed write must not take it back.
    activityMarkSeeds: withActivityMarkSeeds(local.activityMarkSeeds, ui.activityMarkSeeds)
  }
}
