import type { PersistedUIState } from '../../../../../shared/orca-profiles/persisted-ui-state-types'
import { normalizeSidebarBotsHeight } from '../../../../../shared/sidebar-bots-height'
import { normalizeSidebarThreadsPosition } from '../../../../../shared/sidebar-section-order'
import { normalizeBotSidebarView } from '../../../../../shared/bots/sidebar/bot-sidebar-view'
import { normalizeBotChatFolds } from '../../../../../shared/bots/chat-tree/bot-chat-tree'
import { normalizeBotSidebarHiddenChats } from '#shared/bots/sidebar/bot-sidebar-hidden-chats'
import { normalizeBotGroupItemsEverywhere } from '../../../../../shared/bots/groups/bot-group-items-scope-choice'
import type { BotItemActivityMark } from '../../../../../shared/bots/items/bot-item-activity-marks'
import { hydrateBotItemActivityMarks } from './bot-item-activity-marks-write'
import type { UISlice } from './ui-slice-contract'
import { hydrateAgentReadState } from './ui-slice-hydration-values'
import { withActivityMarkSeeds } from '../../../../../shared/agent-status/activity-marks/activity-mark-seeds'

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
  | 'botSidebarHiddenChats'
  | 'botGroupItemsEverywhere'
  | 'botItemActivityMarks'
  | 'sidebarBotsHeight'
  | 'sidebarThreadsHeight'
  | 'sidebarThreadsSizedWithoutProjects'
  | 'sidebarProjectsFirst'
  | 'sidebarThreadsPosition'
> {
  return {
    hideBotCreatedWorkspaces: ui.hideBotCreatedWorkspaces !== false,
    botSidebarView: normalizeBotSidebarView(ui.botSidebarView),
    botChatFolds: normalizeBotChatFolds(ui.botChatFolds),
    botSidebarHiddenChats: normalizeBotSidebarHiddenChats(ui.botSidebarHiddenChats),
    botGroupItemsEverywhere: normalizeBotGroupItemsEverywhere(ui.botGroupItemsEverywhere),
    botItemActivityMarks: hydrateBotItemActivityMarks(ui.botItemActivityMarks, localMarks),
    sidebarBotsHeight: normalizeSidebarBotsHeight(ui.sidebarBotsHeight),
    sidebarThreadsHeight: normalizeSidebarBotsHeight(ui.sidebarThreadsHeight),
    sidebarThreadsSizedWithoutProjects: ui.sidebarThreadsSizedWithoutProjects === true,
    sidebarProjectsFirst: ui.sidebarProjectsFirst === true,
    sidebarThreadsPosition: normalizeSidebarThreadsPosition(ui.sidebarThreadsPosition)
  }
}

/** Agents' read state with the bots sidebar's, so hydration stays one spread. */
export function hydrateReadAndBotState(
  ui: PersistedUIState,
  localMarks: Record<string, BotItemActivityMark>,
  localSeeds: readonly string[]
) {
  return {
    ...hydrateAgentReadState(ui),
    ...hydrateBotSidebarState(ui, localMarks),
    // Seeds only grow: a broadcast from before this window's last seed write must not take it back.
    activityMarkSeeds: withActivityMarkSeeds(localSeeds, ui.activityMarkSeeds)
  }
}
