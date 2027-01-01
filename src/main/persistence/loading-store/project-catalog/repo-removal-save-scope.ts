// Scoped save-notification helpers for repo removal under main-owned layout.

import {
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import type { WorkspaceSessionPartitionId } from '#shared/workspace-session/teammate-homes-session-partition'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import { cachedSessionRefsForSession } from '#shared/workspace-layout/persistence/workspace-layout-load-ties'
import { noteSlicedSessionPatch } from '#shared/workspace-layout/persistence/workspace-layout-session-refs-cache'
import { ownerKeyBelongsToRepo } from '../../../orca-profiles/project-transfer/profile-project-worktree-identity'
import { ownedByPairedHost } from '../../restoring-sessions/persisted-repo-workspace-keys'
import { isWslMoveProjectSessionFrozen } from '../../moving-wsl-projects/quiescence/wsl-move-scope-guard'
import { REMOVE_PROJECT_NON_SESSION_DOMAINS } from '../../profile-save-domains'
import { WORKSPACE_SESSION_DOMAINS } from '../../workspace-session-domains'
import type { StoreRuntimeState } from '../store-runtime-state'
import type { WriteSchedulingOperations } from '../profile-writing/write-scheduling'

export function collectRemovedRepoWorktreeMetaIds(
  worktreeMeta: StoreRuntimeState['state']['worktreeMeta'],
  repoId: string,
  pruneHostId: ExecutionHostId | null
): Set<string> {
  const prefix = `${repoId}::`
  const removed = new Set<string>()
  for (const key of Object.keys(worktreeMeta)) {
    if (
      key.startsWith(prefix) &&
      (pruneHostId === null
        ? !ownedByPairedHost(worktreeMeta[key]?.hostId)
        : (worktreeMeta[key]?.hostId ?? LOCAL_EXECUTION_HOST_ID) === pruneHostId)
    ) {
      removed.add(key)
    }
  }
  return removed
}

function notifyRemovedRepoSession(
  scheduling: WriteSchedulingOperations,
  repoId: string,
  partitionId: WorkspaceSessionPartitionId,
  prev: WorkspaceSessionState | undefined,
  next: WorkspaceSessionState | undefined
): void {
  if (!prev || !next || prev === next) {
    return
  }
  const domain =
    partitionId === LOCAL_EXECUTION_HOST_ID
      ? WORKSPACE_SESSION_DOMAINS[0]
      : WORKSPACE_SESSION_DOMAINS[1]
  const cachedRefs = cachedSessionRefsForSession(prev, partitionId)
  if (!cachedRefs) {
    scheduling.scheduleSave([domain], partitionId)
    return
  }
  const workspaces = new Set<string>()
  const refs = new Set<string>()
  for (const key of cachedRefs.refs.keys()) {
    if (ownerKeyBelongsToRepo(key, repoId)) {
      workspaces.add(key)
      for (const ref of cachedRefs.refs.get(key) ?? []) {
        refs.add(ref)
      }
    }
  }
  noteSlicedSessionPatch(prev, next, [...workspaces], refs.size > 0 ? [...refs] : undefined)
  scheduling.scheduleSave([domain], partitionId, {
    workspaces,
    ...(refs.size > 0 ? { refs } : {})
  })
}

export function scheduleScopedRepoRemovalSaves(args: {
  scheduling: WriteSchedulingOperations
  runtime: Pick<StoreRuntimeState, 'state' | 'heldLayouts'>
  repoId: string
  prevLocal: WorkspaceSessionState | undefined
  prevByHost: Partial<Record<ExecutionHostId, WorkspaceSessionState>> | undefined
  removedWorktreeMetaIds: Set<string>
  wasTwinRepo: boolean
  idStillPresent: boolean
  pairedHost: boolean
}): void {
  const {
    scheduling,
    runtime,
    repoId,
    prevLocal,
    prevByHost,
    removedWorktreeMetaIds,
    wasTwinRepo,
    idStillPresent,
    pairedHost
  } = args
  notifyRemovedRepoSession(
    scheduling,
    repoId,
    LOCAL_EXECUTION_HOST_ID,
    prevLocal,
    runtime.state.workspaceSession
  )
  if (prevByHost) {
    for (const [rawPartitionId, prev] of Object.entries(prevByHost)) {
      const hostId = normalizeExecutionHostId(rawPartitionId)
      if (!hostId) {
        continue
      }
      notifyRemovedRepoSession(
        scheduling,
        repoId,
        hostId,
        prev,
        runtime.state.workspaceSessionsByHostId?.[hostId]
      )
    }
  }
  let hasHeldForRepo = false
  for (const held of runtime.heldLayouts.partitions()) {
    for (const key of Object.keys(held)) {
      if (ownerKeyBelongsToRepo(key, repoId)) {
        hasHeldForRepo = true
        break
      }
    }
    if (hasHeldForRepo) {
      break
    }
  }
  scheduling.scheduleSave(REMOVE_PROJECT_NON_SESSION_DOMAINS, undefined, undefined, {
    removedWorktreeMetaIds,
    preservesRoutingCatalog:
      !wasTwinRepo &&
      !idStillPresent &&
      !pairedHost &&
      !hasHeldForRepo &&
      !isWslMoveProjectSessionFrozen({ repoId })
  })
}
