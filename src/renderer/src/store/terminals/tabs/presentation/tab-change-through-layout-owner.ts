import type { Tab } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../../shared/workspace-layout/layout-owner-switch'
import {
  sendLayoutApply,
  type WindowLayoutCommand
} from '@/runtime/workspace-layout/commands/layout-apply-send'
import { pendingCreatedTab } from '@/runtime/workspace-layout/intents/layout-owner-pane-intents'
import { runtimeEnvironmentIdForWorkspaceOwner } from '@/lib/workspace/ownership/resolve-owner'
import type { WorktreeRuntimeOwnerState } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import { findRenamableUnifiedTab } from './renamable-unified-tab'

/** The change, for the tab-bar tab main knows it by. */
export type TabChange = (
  tabBarTabId: string
) => Extract<WindowLayoutCommand, { type: 'renameTab' | 'setTabProps' }>

type TabOwnerState = WorktreeRuntimeOwnerState & { unifiedTabsByWorktree: Record<string, Tab[]> }

/** What the caller does once main answers: `shown` once main changed its copy, which its frame
 *  draws (the change's own effects, never the change), `refused` when main refuses it.
 *  When `drawAhead` is given, it draws the change locally under a held-tab lock until main replies. */
export type TabChangeAnswers = {
  shown?: () => void
  refused?: () => void
  drawAhead?: () => void
}

/**
 * A tab's own change (title, color, view, launch agent) in a layout-owner build: main changes its
 * copy and its frame draws the change. `local` runs when a paired server holds the tab instead.
 * False when main is not asked (no such tab-bar tab, or a paired server owns the workspace): the
 * caller runs `local`.
 */
export function sendTabChangeToLayoutOwner(
  state: TabOwnerState,
  tab: Pick<Tab, 'id' | 'worktreeId'> | undefined,
  change: TabChange,
  local: () => void,
  answers: TabChangeAnswers = {}
): boolean {
  if (!tab) {
    return false
  }
  // Twins may answer `host_not_owned` and fall back locally, where a held-tab redraw would clobber `asToday`.
  const canDrawAhead =
    Boolean(answers.drawAhead) &&
    runtimeEnvironmentIdForWorkspaceOwner(state, { workspaceId: tab.worktreeId }).kind ===
      'resolved'
  const sent = sendLayoutApply(state, tab.worktreeId, change(tab.id), {
    apply: () => answers.shown?.(),
    asToday: local,
    refused: answers.refused,
    ...(canDrawAhead ? { drawn: true as const } : {})
  })
  if (sent && canDrawAhead) {
    answers.drawAhead?.()
  }
  return sent
}

/**
 * As `sendTabChangeToLayoutOwner`, for a tab addressed as its rename and color are (a terminal by
 * its terminal's id); `local` runs at once when main is not asked. True when main was asked.
 */
export function sendRenamableTabChangeToLayoutOwner(
  state: TabOwnerState,
  tabId: string,
  change: TabChange,
  local: () => void,
  answers?: TabChangeAnswers
): boolean {
  const tab = findRenamableUnifiedTab(state.unifiedTabsByWorktree, tabId)
  if (sendTabChangeToLayoutOwner(state, tab, change, local, answers)) {
    return true
  }
  const pending = ORCA_LAYOUT_OWNER_IS_MAIN ? pendingCreatedTab(tabId) : undefined
  if (pending) {
    void pending.settled.then((outcome) => {
      if (outcome === 'main') {
        if (
          !sendTabChangeToLayoutOwner(
            state,
            { id: pending.tabId, worktreeId: pending.worktreeId },
            change,
            local,
            answers
          )
        ) {
          local()
        }
      } else if (outcome === 'local') {
        local()
      }
    })
    return true
  }
  local()
  return false
}
