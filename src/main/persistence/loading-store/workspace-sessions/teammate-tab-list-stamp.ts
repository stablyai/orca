import {
  TEAMMATE_HOMES_SESSION_PARTITION,
  type WorkspaceSessionPartitionId
} from '../../../../shared/workspace-session/teammate-homes-session-partition'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { isPersonWorkspaceKey } from '../../../../shared/workspace/identity/person-workspace-key'
import type { PersistedState } from '../../../../shared/orca-profiles/persisted-state-types'

function tabIdsOf(session: WorkspaceSessionState | undefined, worktreeId: string): string {
  if (!session) {
    return ''
  }
  return [
    ...(session.unifiedTabs?.[worktreeId] ?? []).map((tab) => tab.id),
    ...(session.tabsByWorktree?.[worktreeId] ?? []).map((tab) => tab.id),
    ...(session.openFilesByWorktree?.[worktreeId] ?? []).map((file) => file.filePath),
    ...(session.browserTabsByWorktree?.[worktreeId] ?? []).map((tab) => tab.id),
    // A teammate's pages render on their computer and are saved only here.
    ...(session.clientHostedBrowserPagesByWorktree?.[worktreeId] ?? []).map(
      (page) => page.browserPageId
    )
  ]
    .sort()
    .join('\n')
}

function listedWorkspaces(session: WorkspaceSessionState): Set<string> {
  return new Set([
    ...Object.keys(session.unifiedTabs ?? {}),
    ...Object.keys(session.tabsByWorktree ?? {}),
    ...Object.keys(session.openFilesByWorktree ?? {}),
    ...Object.keys(session.browserTabsByWorktree ?? {}),
    ...Object.keys(session.clientHostedBrowserPagesByWorktree ?? {})
  ])
}

/** Stamps when each teammate's tab list last gained or lost a tab, so the owner's People panel can
 *  show it. Only their partition carries it; a write that leaves a list alone keeps its time. */
export function withTeammateTabListStamps(
  prior: WorkspaceSessionState | undefined,
  next: WorkspaceSessionState,
  now = Date.now()
): WorkspaceSessionState {
  const stamps: Record<string, number> = {
    ...(next.tabListChangedAtByWorktree ?? prior?.tabListChangedAtByWorktree)
  }
  const candidates = new Set([
    ...listedWorkspaces(next),
    ...(prior ? listedWorkspaces(prior) : []),
    ...Object.keys(stamps)
  ])
  let changed = false
  for (const worktreeId of candidates) {
    // Emptying a list is still a tab-list change; only workspace removal clears the stamp.
    if (tabIdsOf(prior, worktreeId) !== tabIdsOf(next, worktreeId)) {
      stamps[worktreeId] = now
      changed = true
    }
  }
  return changed || next.tabListChangedAtByWorktree !== prior?.tabListChangedAtByWorktree
    ? { ...next, tabListChangedAtByWorktree: stamps }
    : next
}

/** Stores (or removes when undefined) a non-local partition's session; whole-workspace drops pass `stampTeammateTabList: false`. */
export function storePartitionSession(
  state: Pick<PersistedState, 'workspaceSessionsByHostId'>,
  partition: WorkspaceSessionPartitionId,
  session: WorkspaceSessionState | undefined,
  options: { stampTeammateTabList?: boolean } = {}
): void {
  const next = { ...state.workspaceSessionsByHostId }
  if (session === undefined) {
    delete next[partition]
  } else {
    next[partition] =
      partition === TEAMMATE_HOMES_SESSION_PARTITION && options.stampTeammateTabList !== false
        ? withTeammateTabListStamps(state.workspaceSessionsByHostId?.[partition], session)
        : session
  }
  state.workspaceSessionsByHostId = next
}

/** A teammate's frame carries when their list last changed; a list saved before the stamp existed
 *  reads its newest tab's open time. Every other frame goes out as it was. */
export function withTeammateTabListChangedAt<F extends { worktree: string }>(
  frame: F,
  saved:
    | {
        tabListChangedAtByWorktree?: Readonly<Record<string, number>>
        unifiedTabs?: Readonly<Record<string, readonly { createdAt: number }[]>>
      }
    | undefined
): F | (F & { tabListChangedAt: number }) {
  if (!isPersonWorkspaceKey(frame.worktree)) {
    return frame
  }
  const changedAt =
    saved?.tabListChangedAtByWorktree?.[frame.worktree] ??
    Math.max(0, ...(saved?.unifiedTabs?.[frame.worktree] ?? []).map((tab) => tab.createdAt))
  return changedAt > 0 ? { ...frame, tabListChangedAt: changedAt } : frame
}
