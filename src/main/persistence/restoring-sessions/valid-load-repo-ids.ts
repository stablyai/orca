// Shared rule for repo ids preserved at profile load before worktree scans run.

import { parseExecutionHostId } from '../../../shared/execution-host/execution-host'
import type { WorkspaceSessionState } from '../../../shared/workspace-session/workspace-session-state-types'
import { collectPersistedWorktreeIdsForSessionHydration } from '../../../shared/worktree/catalog/degraded-repo-worktree-validity'
import { getRepoIdFromWorktreeId } from '../../../shared/worktree/id'
import {
  addRecordedWslMovedRepoIds,
  canProveRepoIdsNotWslMoved
} from '../moving-wsl-projects/desktop-state/wsl-moved-chat-record-lookup'

const ownedByPairedHost = (hostId: string | null | undefined): boolean =>
  parseExecutionHostId(hostId)?.kind === 'runtime'

/**
 * Registered, staged-migration, and paired-host repos survive profile load. Null while the
 * moved-chat record is unread: every repo survives then, as any could be a moved project's.
 */
export function loadValidRepoIds(
  repos: readonly { id: string }[],
  state: {
    orcadMigrationStagedCatalogs?: readonly {
      manifest: { payload: { repositories: readonly { id: string }[] } }
    }[]
    worktreeMeta: Readonly<Record<string, { hostId?: string | null }>>
    workspaceSessionsByHostId?: Readonly<Record<string, WorkspaceSessionState | undefined>>
  },
  provable = canProveRepoIdsNotWslMoved()
): Set<string> | null {
  if (!provable) {
    return null
  }
  const repoIds = new Set(repos.map((repo) => repo.id))
  // A moved project's chats outlive its retained row; its record keeps them, failing closed.
  addRecordedWslMovedRepoIds(repoIds)
  for (const staged of state.orcadMigrationStagedCatalogs ?? []) {
    for (const repo of staged.manifest.payload.repositories) {
      repoIds.add(repo.id)
    }
  }
  for (const [worktreeId, meta] of Object.entries(state.worktreeMeta)) {
    if (ownedByPairedHost(meta.hostId)) {
      repoIds.add(getRepoIdFromWorktreeId(worktreeId))
    }
  }
  for (const [hostId, session] of Object.entries(state.workspaceSessionsByHostId ?? {})) {
    if (session && ownedByPairedHost(hostId)) {
      for (const key of collectPersistedWorktreeIdsForSessionHydration(session)) {
        repoIds.add(getRepoIdFromWorktreeId(key))
      }
    }
  }
  return repoIds
}
