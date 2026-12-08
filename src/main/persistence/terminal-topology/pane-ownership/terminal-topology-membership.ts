import { storePartitionSession } from '../../loading-store/workspace-sessions/teammate-tab-list-stamp'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import {
  executionHostOfPartition,
  type WorkspaceSessionPartitionId
} from '../../../../shared/workspace-session/teammate-homes-session-partition'
import type { PersistedState } from '../../../../shared/orca-profiles/persisted-state-types'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { getRepoIdFromWorktreeId } from '../../../../shared/worktree/id'
import { layoutContainsLeafId } from '../../../../shared/workspace-layout/terminal-topology/terminal-pane-tree'

export function advanceTerminalTopologyRevision(
  session: WorkspaceSessionState,
  worktreeId: string
): WorkspaceSessionState {
  const repoId = getRepoIdFromWorktreeId(worktreeId)
  return {
    ...session,
    terminalTopologyRevisionByRepoId: {
      ...session.terminalTopologyRevisionByRepoId,
      [repoId]: (session.terminalTopologyRevisionByRepoId?.[repoId] ?? 0) + 1
    }
  }
}

/** Resolve current ownership after detaches; leaf IDs survive moves while tab IDs do not. */
export function findTerminalTabIdForLeaf(
  session: WorkspaceSessionState | undefined,
  leafId: string
): string | undefined {
  const layouts = session?.terminalLayoutsByTabId
  if (!layouts) {
    return undefined
  }
  for (const tabId of Object.keys(layouts)) {
    if (layoutContainsLeafId(layouts[tabId]?.root ?? null, leafId)) {
      return tabId
    }
  }
  return undefined
}

export function hasHostAuthoritativeTerminalMembership(
  session: WorkspaceSessionState | undefined,
  worktreeId: string
): boolean {
  const repoId = getRepoIdFromWorktreeId(worktreeId)
  return (
    (session?.terminalTopologyRevisionByRepoId?.[repoId] ?? 0) > 0 ||
    Object.values(session?.terminalSurfaceTombstonesByPaneKey ?? {}).some(
      (tombstone) => tombstone.worktreeId === worktreeId
    )
  )
}

export type TerminalSessionPartition = {
  hostId: WorkspaceSessionPartitionId
  session: WorkspaceSessionState
}

/** Runtime partitions mirror another host; local and SSH ones, and the teammates' local one, own their panes. */
export function isTerminalOwnerPartition(hostId: WorkspaceSessionPartitionId): boolean {
  const kind = parseExecutionHostId(executionHostOfPartition(hostId))?.kind
  return kind === 'local' || kind === 'ssh'
}

export function assignWorkspaceSessionPartition(
  state: Pick<PersistedState, 'workspaceSession' | 'workspaceSessionsByHostId'>,
  hostId: WorkspaceSessionPartitionId,
  session: WorkspaceSessionState | undefined,
  options?: { stampTeammateTabList?: boolean }
): 'workspaceSession' | 'workspaceSessionsByHostId' {
  // Local belongs only in workspaceSession, never the host-partition map.
  if (hostId === LOCAL_EXECUTION_HOST_ID) {
    if (session !== undefined) {
      state.workspaceSession = session
    }
    return 'workspaceSession'
  }
  storePartitionSession(state, hostId, session, options)
  return 'workspaceSessionsByHostId'
}
