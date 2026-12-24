import { mirrorBrowserAgentPageActive } from '@/components/browser-pane/agent-cursor/browser-agent-activity-state'
import { getBrowserPageRemoteOwnerEnvironmentId } from '../../browser/ownership/remote-browser-tab-ownership'
import type { ReadyBrowserSurface, WebSessionTabsSyncState } from '../state'

type PendingActivity = {
  environmentId: string
  worktreeId: string
  pageId: string
  activityId?: string
}

// session.tabs can publish a server page before its layout frame arrives.
const MAX_PENDING_PAGES = 200
const pending = new Set<PendingActivity>()

export function clearPendingBrowserActivity(environmentId?: string, worktreeId?: string): void {
  for (const entry of pending) {
    if (
      (environmentId === undefined || entry.environmentId === environmentId) &&
      (worktreeId === undefined || entry.worktreeId === worktreeId)
    ) {
      pending.delete(entry)
    }
  }
}

export function replacePendingBrowserActivity(
  environmentId: string,
  worktreeId: string,
  unmatched: Iterable<ReadyBrowserSurface>
): void {
  clearPendingBrowserActivity(environmentId, worktreeId)
  for (const row of unmatched) {
    if (row.agentDriving !== true || row.placement?.kind === 'client') {
      continue
    }
    pending.add({
      environmentId,
      worktreeId,
      pageId: row.browserPageId,
      activityId: row.agentDrivingActivityId
    })
    if (pending.size > MAX_PENDING_PAGES) {
      pending.delete(pending.values().next().value!)
    }
  }
}

export function applyPendingBrowserActivity(
  state: WebSessionTabsSyncState,
  environmentId: string,
  drawnWorktrees: ReadonlySet<string>
): void {
  for (const entry of pending) {
    const { worktreeId, pageId, activityId } = entry
    if (entry.environmentId !== environmentId || !drawnWorktrees.has(worktreeId)) {
      continue
    }
    const drawn = state.browserTabsByWorktree[worktreeId]?.some((workspace) =>
      state.browserPagesByWorkspace[workspace.id]?.some(
        (page) =>
          page.id === pageId &&
          getBrowserPageRemoteOwnerEnvironmentId(state, page, environmentId) === environmentId
      )
    )
    if (drawn) {
      pending.delete(entry)
      mirrorBrowserAgentPageActive(pageId, true, worktreeId, activityId)
    }
  }
}
