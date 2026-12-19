import type { PersistedUIState } from '../../../../../shared/orca-profiles/persisted-ui-state-types'
import { normalizeSidebarBotsHeight } from '../../../../../shared/sidebar-bots-height'
import { normalizeBotSidebarView } from '../../../../../shared/bots/bot-sidebar-view'
import { normalizeBotChatFolds } from '../../../../../shared/bots/bot-chat-tree'
import { hydrateBotItemActivityMarks } from './bot-item-activity-marks-write'
import { hydrateBotSquadFolds, hydrateBotSquads } from './bot-squads-write'
import type { UISlice } from './ui-slice-contract'
import { hydrateAgentReadState } from './ui-slice-hydration-values'
import { withActivityMarkSeeds } from '../../../../../shared/agent-status/activity-marks/activity-mark-seeds'

// Why re-exported: hydration actions import both on one line, keeping that file within max-lines.
export { hydrateOneShotNoticesSeen, sanitizeTaskResumeState } from './ui-slice-hydration-values'

type LocalBotHydrationState = Pick<
  UISlice,
  'botItemActivityMarks' | 'activityMarkSeeds' | 'botSquads' | 'botSquadFolds'
>

export function hydrateBotSidebarState(
  ui: PersistedUIState,
  local: Pick<UISlice, 'botItemActivityMarks' | 'botSquads' | 'botSquadFolds'>,
  source?: 'startup' | 'startup-fallback' | 'sync'
): Pick<
  UISlice,
  | 'hideBotCreatedWorkspaces'
  | 'botSidebarView'
  | 'botChatFolds'
  | 'botSquads'
  | 'botSquadFolds'
  | 'botItemActivityMarks'
  | 'sidebarBotsHeight'
  | 'sidebarProjectsFirst'
> {
  return {
    hideBotCreatedWorkspaces: ui.hideBotCreatedWorkspaces !== false,
    botSidebarView: normalizeBotSidebarView(ui.botSidebarView),
    botChatFolds: normalizeBotChatFolds(ui.botChatFolds),
    botSquads: hydrateBotSquads(ui.botSquads, local.botSquads, source),
    botSquadFolds: hydrateBotSquadFolds(ui.botSquadFolds, local.botSquadFolds, source),
    botItemActivityMarks: hydrateBotItemActivityMarks(
      ui.botItemActivityMarks,
      local.botItemActivityMarks
    ),
    sidebarBotsHeight: normalizeSidebarBotsHeight(ui.sidebarBotsHeight),
    sidebarProjectsFirst: ui.sidebarProjectsFirst === true
  }
}

/** Agents' read state with the bots sidebar's, so hydration stays one spread. */
export function hydrateReadAndBotState(
  ui: PersistedUIState,
  local: LocalBotHydrationState,
  source?: 'startup' | 'startup-fallback' | 'sync'
) {
  return {
    ...hydrateAgentReadState(ui),
    ...hydrateBotSidebarState(ui, local, source),
    // Seeds only grow: a broadcast from before this window's last seed write must not take it back.
    activityMarkSeeds: withActivityMarkSeeds(local.activityMarkSeeds, ui.activityMarkSeeds)
  }
}
