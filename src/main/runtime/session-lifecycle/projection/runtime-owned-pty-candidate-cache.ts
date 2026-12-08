// Incremental cache of worktrees holding serve/SSH-owned PTYs in a WorkspaceSessionState.

import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import { patchDeltaWorktreeKeysBetween } from '../../../../shared/workspace-layout/persistence/workspace-layout-session-patch-lineage'

type CandidateCacheSlot = {
  session: WorkspaceSessionState
  tabsByWorktree: WorkspaceSessionState['tabsByWorktree']
  terminalLayoutsByTabId: WorkspaceSessionState['terminalLayoutsByTabId']
  matchingWorktrees: Set<string>
}

function worktreeHasServeOrSshPty(
  session: WorkspaceSessionState,
  worktreeId: string,
  isServeOrSsh: (ptyId: string | null | undefined) => boolean
): boolean {
  const tabs = session.tabsByWorktree?.[worktreeId]
  if (!tabs) {
    return false
  }
  for (const tab of tabs) {
    if (isServeOrSsh(tab.ptyId)) {
      return true
    }
    const leafPtyIds = session.terminalLayoutsByTabId?.[tab.id]?.ptyIdsByLeafId
    if (leafPtyIds) {
      for (const ptyId of Object.values(leafPtyIds)) {
        if (isServeOrSsh(ptyId)) {
          return true
        }
      }
    }
  }
  return false
}

/** Tracks worktrees with serve/SSH PTY bindings across scoped session edits without whole-session scans. */
export class RuntimeOwnedPtyCandidateCache {
  private slot: CandidateCacheSlot | null = null

  hasServeOrSshPty(
    session: WorkspaceSessionState,
    isServeOrSsh: (ptyId: string | null | undefined) => boolean
  ): boolean {
    if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
      return Object.keys(session.tabsByWorktree ?? {}).some((worktreeId) =>
        worktreeHasServeOrSshPty(session, worktreeId, isServeOrSsh)
      )
    }
    const existing = this.slot
    if (existing) {
      if (
        existing.session === session ||
        (existing.tabsByWorktree === session.tabsByWorktree &&
          existing.terminalLayoutsByTabId === session.terminalLayoutsByTabId)
      ) {
        existing.session = session
        return existing.matchingWorktrees.size > 0
      }
      const deltaKeys = patchDeltaWorktreeKeysBetween(existing.session, session)
      if (deltaKeys !== null) {
        for (const worktreeId of deltaKeys) {
          if (worktreeHasServeOrSshPty(session, worktreeId, isServeOrSsh)) {
            existing.matchingWorktrees.add(worktreeId)
          } else {
            existing.matchingWorktrees.delete(worktreeId)
          }
        }
        existing.session = session
        existing.tabsByWorktree = session.tabsByWorktree
        existing.terminalLayoutsByTabId = session.terminalLayoutsByTabId
        return existing.matchingWorktrees.size > 0
      }
    }
    const matchingWorktrees = new Set<string>()
    for (const worktreeId of Object.keys(session.tabsByWorktree ?? {})) {
      if (worktreeHasServeOrSshPty(session, worktreeId, isServeOrSsh)) {
        matchingWorktrees.add(worktreeId)
      }
    }
    this.slot = {
      session,
      tabsByWorktree: session.tabsByWorktree,
      terminalLayoutsByTabId: session.terminalLayoutsByTabId,
      matchingWorktrees
    }
    return matchingWorktrees.size > 0
  }

  hasCandidate(
    session: WorkspaceSessionState,
    isServeOrSsh: (ptyId: string | null | undefined) => boolean,
    getExpiredLeaseTabIdsByWorktree: () => ReadonlyMap<string, ReadonlySet<string | undefined>>
  ): boolean {
    if (this.hasServeOrSshPty(session, isServeOrSsh)) {
      return true
    }
    const expired = getExpiredLeaseTabIdsByWorktree()
    if (expired.size === 0) {
      return false
    }
    for (const [worktreeId, tabIds] of expired) {
      const tabs = session.tabsByWorktree?.[worktreeId]
      if (tabs?.some((tab) => tabIds.has(tab.id))) {
        return true
      }
    }
    return false
  }
}
