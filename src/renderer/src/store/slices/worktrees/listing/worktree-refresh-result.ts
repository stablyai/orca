import { resolveQualifiedIndexedRepoOwnerForHost } from '@/lib/workspace/ownership/repo-owner-index'
import { worktreeCatalogVersionKey } from './worktree-catalog-version-state'
import type { AppState } from '../../../types'
import { isCurrentDetectedWorktreeRefresh } from './detected-worktree-refresh-admission'
import { getCurrentDirectSshAuthority } from './direct-ssh-authority'
import {
  canonicalExecutionHostId,
  getRepoSshConnectionId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import type {
  AdmittedDetectedWorktreeRefresh,
  WorktreeCatalogAuthority
} from './worktree-slice-types'

// A fallback listing can clear catalog authority. Keep scan order only while someone waits for one.
const watching = new Map<string, { users: number; lastApplied: number }>()

function scanKey(repoId: string, hostId: ExecutionHostId): string {
  return worktreeCatalogVersionKey(repoId, canonicalExecutionHostId(hostId) ?? hostId)
}

export function watchWorktreeScans(repoId: string, hostId: ExecutionHostId | null): () => void {
  if (!hostId) {
    return () => {}
  }
  const key = scanKey(repoId, hostId)
  const watch = watching.get(key) ?? { users: 0, lastApplied: 0 }
  watch.users++
  watching.set(key, watch)
  return () => {
    if (--watch.users === 0) {
      watching.delete(key)
    }
  }
}

export function lastAppliedWorktreeScan(repoId: string, hostId: ExecutionHostId): number {
  return watching.get(scanKey(repoId, hostId))?.lastApplied ?? 0
}

export function noteAppliedWorktreeScan(
  repoId: string,
  refresh: AdmittedDetectedWorktreeRefresh
): void {
  const { providerSequence, executionHostId, result } = refresh
  if (
    watching.size &&
    providerSequence !== undefined &&
    result.authoritative &&
    result.source === 'git'
  ) {
    const watch = watching.get(scanKey(repoId, executionHostId))
    if (watch) {
      watch.lastApplied = Math.max(watch.lastApplied, providerSequence)
    }
  }
}

type RefreshFailure = WorktreeCatalogAuthority & {
  error: unknown
  connectionId: string | null
  repoId: string
  path: string
  requestedAfter: number
}

export function isCurrentRefreshFailure(
  state: Pick<AppState, 'repos' | 'sshConnectionStates'>,
  failure: RefreshFailure
): boolean {
  const { repoId, executionHostId } = failure
  const resolution = resolveQualifiedIndexedRepoOwnerForHost(
    state.repos,
    repoId,
    executionHostId,
    failure.runtimeAuthority ? failure.connectionId : undefined
  )
  const owner = resolution.kind === 'resolved' ? resolution.owner : null
  if (
    !owner ||
    !('path' in owner) ||
    owner.path !== failure.path ||
    getRepoSshConnectionId(owner) !== failure.connectionId ||
    lastAppliedWorktreeScan(repoId, executionHostId) > failure.requestedAfter ||
    (!failure.directSshAuthority && getCurrentDirectSshAuthority(state, executionHostId))
  ) {
    return false
  }
  return isCurrentDetectedWorktreeRefresh(state, failure)
}

export type WorktreeRefreshResult = {
  repoId: string
  hostId: ExecutionHostId
  refresh: AdmittedDetectedWorktreeRefresh | null
  failure?: RefreshFailure
}
