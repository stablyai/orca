import { useMemo } from 'react'
import { tabHasLivePty } from '../../../../../../shared/workspace-layout/terminal-surfaces/tab-has-live-pty'
import type { BrowserWorkspace } from '../../../../../../shared/browser/workspaces/browser-workspace-types'
import { hasOwnBrowserActivity } from '@/lib/workspace/activity/worktree-activity-state'
import type { WorktreeLineage } from '../../../../../../shared/worktree/lineage-types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import type { Tab } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import { isStructuredTab } from '../../../../../../shared/agent-session/view/structured-agent-session-tab'
import type { StructuredChatSleptAtByPaneKey } from '@/store/slices/agent-status/structured-sessions/structured-chat-slept-at'
import { getWorkspaceDeleteLineage } from '../deletion/workspace-delete-lineage'
import { chatPaneKey } from '../../../../../../shared/agent-session/view/structured-agent-session-projection'

type WorkspaceActivityMaps = {
  tabsByWorktree: Record<string, { id: string }[]>
  ptyIdsByTabId: Record<string, string[]>
  browserTabsByWorktree: Record<string, Pick<BrowserWorkspace, 'id' | 'isPairedDesktopPage'>[]>
  unifiedTabsByWorktree: Record<string, Tab[]>
  agentStatusByPaneKey: ReadonlyMap<string, { structuredHostOwned?: true }>
  structuredChatSleptAtByPaneKey: StructuredChatSleptAtByPaneKey
}

export type WorkspaceLineageMenuActions = {
  descendants: Worktree[]
  targets: Worktree[]
  sleepableTargets: Worktree[]
}

export function hasSleepableWorkspaceActivity(
  worktreeId: string,
  activity: WorkspaceActivityMaps
): boolean {
  const tabs = activity.tabsByWorktree[worktreeId] ?? []
  return (
    tabs.some((tab) => tabHasLivePty(activity.ptyIdsByTabId, tab.id)) ||
    hasOwnBrowserActivity(activity.browserTabsByWorktree[worktreeId]) ||
    // An idle-ended chat still needs Sleep to hide it, even when its legacy tab has no host stamp.
    (activity.unifiedTabsByWorktree[worktreeId] ?? []).some(
      (tab) =>
        isStructuredTab(tab) &&
        (activity.agentStatusByPaneKey.get(chatPaneKey(tab.entityId))?.structuredHostOwned ===
          true ||
          activity.structuredChatSleptAtByPaneKey[chatPaneKey(tab.entityId)] === null)
    )
  )
}

export function getWorkspaceLineageMenuActions(args: {
  parent: Worktree
  worktrees: readonly Worktree[]
  lineageById: Record<string, WorktreeLineage>
  activity: WorkspaceActivityMaps
}): WorkspaceLineageMenuActions {
  const { descendants } = getWorkspaceDeleteLineage(args.parent, args.worktrees, args.lineageById)
  const targets = [args.parent, ...descendants]
  return {
    descendants,
    targets,
    sleepableTargets: targets.filter((target) =>
      hasSleepableWorkspaceActivity(target.id, args.activity)
    )
  }
}

const EMPTY_LINEAGE_MENU_ACTIONS: WorkspaceLineageMenuActions = {
  descendants: [],
  targets: [],
  sleepableTargets: []
}

export function useWorkspaceLineageMenuActions(
  args: Parameters<typeof getWorkspaceLineageMenuActions>[0] & { enabled: boolean }
): WorkspaceLineageMenuActions {
  const { enabled, parent, worktrees, lineageById, activity } = args
  const {
    tabsByWorktree,
    ptyIdsByTabId,
    browserTabsByWorktree,
    unifiedTabsByWorktree,
    agentStatusByPaneKey,
    structuredChatSleptAtByPaneKey
  } = activity
  return useMemo(
    () =>
      enabled
        ? getWorkspaceLineageMenuActions({
            parent,
            worktrees,
            lineageById,
            activity: {
              tabsByWorktree,
              ptyIdsByTabId,
              browserTabsByWorktree,
              unifiedTabsByWorktree,
              agentStatusByPaneKey,
              structuredChatSleptAtByPaneKey
            }
          })
        : EMPTY_LINEAGE_MENU_ACTIONS,
    [
      agentStatusByPaneKey,
      browserTabsByWorktree,
      enabled,
      structuredChatSleptAtByPaneKey,
      lineageById,
      parent,
      ptyIdsByTabId,
      tabsByWorktree,
      unifiedTabsByWorktree,
      worktrees
    ]
  )
}
