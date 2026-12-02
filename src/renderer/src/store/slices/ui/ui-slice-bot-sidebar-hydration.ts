import type { PersistedUIState } from '../../../../../shared/orca-profiles/persisted-ui-state-types'
import { normalizeSidebarBotsHeight } from '../../../../../shared/sidebar-bots-height'
import { normalizeBotSidebarView } from '../../../../../shared/bots/bot-sidebar-view'
import { normalizeBotChatFolds } from '../../../../../shared/bots/bot-chat-tree'
import type { BotItemActivityMark } from '../../../../../shared/bots/bot-item-activity-marks'
import { hydrateBotItemActivityMarks } from './bot-item-activity-marks-write'
import type { UISlice } from './ui-slice-contract'
import { hydrateAgentReadState } from './ui-slice-hydration-values'

// Why re-exported: hydration actions import both on one line, keeping that file within max-lines.
export { hydrateOneShotNoticesSeen, sanitizeTaskResumeState } from './ui-slice-hydration-values'

export function hydrateBotSidebarState(
  ui: PersistedUIState,
  localMarks: Record<string, BotItemActivityMark>
): Pick<
  UISlice,
  | 'hideBotCreatedWorkspaces'
  | 'botSidebarView'
  | 'botChatFolds'
  | 'botItemActivityMarks'
  | 'sidebarBotsHeight'
  | 'sidebarProjectsFirst'
> {
  return {
    hideBotCreatedWorkspaces: ui.hideBotCreatedWorkspaces !== false,
    botSidebarView: normalizeBotSidebarView(ui.botSidebarView),
    botChatFolds: normalizeBotChatFolds(ui.botChatFolds),
    botItemActivityMarks: hydrateBotItemActivityMarks(ui.botItemActivityMarks, localMarks),
    sidebarBotsHeight: normalizeSidebarBotsHeight(ui.sidebarBotsHeight),
    sidebarProjectsFirst: ui.sidebarProjectsFirst === true
  }
}

/** Agents' read state with the bots sidebar's, so hydration stays one spread. */
export function hydrateReadAndBotState(
  ui: PersistedUIState,
  localMarks: Record<string, BotItemActivityMark>
) {
  return { ...hydrateAgentReadState(ui), ...hydrateBotSidebarState(ui, localMarks) }
}
