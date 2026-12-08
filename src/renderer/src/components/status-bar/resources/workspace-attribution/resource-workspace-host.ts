import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  toSshExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { parseWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import { physicalWorkspaceOf } from '../../../../../../shared/workspace/identity/person-workspace-key'
import type { Worktree } from '../../../../../../shared/worktree/types'
import type { MergeContext } from './resource-usage-merge-types'

type WorkspaceHostContext = Pick<
  MergeContext,
  'worktreeById' | 'ambiguousWorktreeIds' | 'repoConnectionIdById' | 'repoRuntimeHostIdById'
>

/** Folder catalog row for host/name attribution; a duplicated id cannot choose a host, so it yields nothing. */
export function resolveResourceFolderWorkspace(
  ctx: Pick<MergeContext, 'worktreeById' | 'ambiguousWorktreeIds'>,
  worktreeId: string
): Worktree | undefined {
  const physical = physicalWorkspaceOf(worktreeId)
  if (parseWorkspaceKey(physical)?.type !== 'folder' || ctx.ambiguousWorktreeIds?.has(physical)) {
    return undefined
  }
  return ctx.worktreeById?.get(physical)
}

export function resolveResourceWorkspaceHost(
  ctx: WorkspaceHostContext,
  worktreeId: string,
  repoId: string
): { isRemote: boolean; runtimeHostId: string | null; hostId: ExecutionHostId } {
  const folder = resolveResourceFolderWorkspace(ctx, worktreeId)
  const host = folder ? parseExecutionHostId(folder.hostId ?? 'local') : null
  const connectionId = ctx.repoConnectionIdById.get(repoId)
  const repoRuntimeHostId = ctx.repoRuntimeHostIdById.get(repoId)
  return {
    hostId: host
      ? host.id
      : (parseExecutionHostId(repoRuntimeHostId)?.id ??
        (connectionId ? toSshExecutionHostId(connectionId) : LOCAL_EXECUTION_HOST_ID)),
    // Folder siblings may execute on different hosts within the same project group.
    isRemote: host ? host.kind === 'ssh' : ctx.repoConnectionIdById.get(repoId) != null,
    runtimeHostId: host
      ? host.kind === 'runtime'
        ? host.id
        : null
      : (ctx.repoRuntimeHostIdById.get(repoId) ?? null)
  }
}
