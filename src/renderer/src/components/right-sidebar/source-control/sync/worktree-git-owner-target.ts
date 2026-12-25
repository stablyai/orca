import { useSourceControlWatchConsumer } from '@/components/editor/external-changes/watching/source-control-watch-consumers'
import { attachedWorktreeOwnerKey } from '../../folder-workspaces/folder-workspace-attached-worktrees'
import type { SourceControlScope } from '../panel/worktree-scope'
import { useMemo } from 'react'
import {
  resolveOwner,
  runtimeTargetForWorkspaceOwner
} from '@/lib/workspace/ownership/resolve-owner'
import { runtimeTargetForOwnerEnvironment } from '@/runtime/rpc/targets/runtime-client-target'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { useAppStore } from '@/store/index'
import type { WorktreeOperationRouteState } from '@/lib/workspace/ownership/worktree-operation-route'
import { useAppStoreFieldsWhen } from '@/store/use-app-store-keys'
import {
  OWNER_FIELDS,
  ACTIVE_OWNER_FIELDS
} from '@/runtime/sync-runtime-graph/catalog-owner-equality'
import { UNRESOLVED_GIT_HOST_ERROR } from '@/store/slices/editor/git/git-operation-target'
import type { AttachedWorktreeOwner } from '../../folder-workspaces/folder-workspace-attached-worktrees'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'

export function sourceControlFileWatchRuntimeEnvironmentId(
  state: WorktreeOperationRouteState,
  owner: AttachedWorktreeOwner
): string | null | undefined {
  const match = resolveOwner(state, {
    workspaceId: owner.worktreeId,
    hostId: owner.executionHostId
  })
  // A runtime proxy to nested SSH cannot watch that filesystem either.
  if (match.kind !== 'resolved' || match.owner.at !== 'local') {
    return undefined
  }
  const endpoint = match.owner.endpoint
  return endpoint.kind === 'environment' ? endpoint.environmentId : null
}

export function useSourceControlFileWatch(
  owner: SourceControlScope | null,
  enabled: boolean
): string | null | undefined {
  const fileWatchRuntimeEnvironmentId = useAppStoreFieldsWhen(
    !!owner && enabled,
    [...OWNER_FIELDS, ...ACTIVE_OWNER_FIELDS],
    (state) => (owner ? sourceControlFileWatchRuntimeEnvironmentId(state, owner) : undefined),
    undefined
  )
  useSourceControlWatchConsumer(
    owner ? attachedWorktreeOwnerKey(owner) : '',
    owner && enabled && fileWatchRuntimeEnvironmentId !== undefined
      ? {
          worktreeId: owner.worktreeId,
          worktreePath: owner.worktree.path,
          connectionId: owner.repo.connectionId ?? undefined,
          runtimeEnvironmentId: fileWatchRuntimeEnvironmentId
        }
      : null
  )
  return fileWatchRuntimeEnvironmentId
}

function ownerTargetFor(
  state: WorktreeOperationRouteState,
  worktreeId: string | null | undefined,
  hostId?: ExecutionHostId
): RuntimeClientTarget | null {
  return worktreeId
    ? runtimeTargetForWorkspaceOwner(state, {
        workspaceId: worktreeId,
        ...(hostId ? { hostId } : {})
      })
    : null
}

/** Resolve the worktree owner, never mutable host focus; missing/disagreeing rows return null. */
export function getWorktreeGitOwnerTarget(
  worktreeId: string | null | undefined
): RuntimeClientTarget | null {
  return ownerTargetFor(useAppStore.getState(), worktreeId)
}

/** {@link getWorktreeGitOwnerTarget} as a hook with a stable identity per owner. */
export function useWorktreeGitOwnerTarget(
  worktreeId: string | null | undefined,
  hostId?: ExecutionHostId
): RuntimeClientTarget | null {
  // Subscribe by primitive owner key; fresh resolver objects would rerender every write.
  const ownerKey = useAppStore((state) => {
    const target = ownerTargetFor(state, worktreeId, hostId)
    return target ? (target.kind === 'environment' ? `env:${target.environmentId}` : 'local') : null
  })
  return useMemo(
    () =>
      ownerKey === null
        ? null
        : runtimeTargetForOwnerEnvironment(ownerKey === 'local' ? null : ownerKey.slice(4)),
    [ownerKey]
  )
}

/** The owner transport for a git call, or the unresolved-host refusal the caller already surfaces. */
export function requireGitOwnerTarget(target: RuntimeClientTarget | null): RuntimeClientTarget {
  if (!target) {
    throw new Error(UNRESOLVED_GIT_HOST_ERROR)
  }
  return target
}
