import type { AppState } from '@/store/types'
import { parseWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import { resolveQualifiedIndexedFolderWorkspace } from '@/store/folder-workspaces/folder-workspace-record-index'
import { isWorktreeRetiredByRemoval } from '../../../../../shared/worktree/removal/removal-visibility'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'

export type PluginChatWorkspace = { id: string; hostId: ExecutionHostId }

export function resolvePluginChatWorkspace(
  state: Pick<AppState, 'worktreesByRepo' | 'folderWorkspaces' | 'projectGroups' | 'repos'>,
  id: string
): PluginChatWorkspace | 'ambiguous' | null {
  const scope = parseWorkspaceKey(id)
  if (scope?.type === 'folder') {
    const local = resolveQualifiedIndexedFolderWorkspace(
      state,
      scope.folderWorkspaceId,
      LOCAL_EXECUTION_HOST_ID
    )
    const result =
      local.kind === 'missing'
        ? resolveQualifiedIndexedFolderWorkspace(state, scope.folderWorkspaceId)
        : local
    return result.kind === 'selected'
      ? { id, hostId: result.value.hostId }
      : result.kind === 'ambiguous'
        ? 'ambiguous'
        : null
  }
  const rows: PluginChatWorkspace[] = []
  const identity = id.startsWith('identity:') ? id.slice('identity:'.length) : null
  for (const worktrees of Object.values(selectWorktreesByRepo(state))) {
    for (const worktree of worktrees) {
      if (
        (identity !== null ? worktree.identity?.key !== identity : worktree.id !== id) ||
        isWorktreeRetiredByRemoval(worktree)
      ) {
        continue
      }
      const runtime = worktree.runtimeOwnerEnvironmentId?.trim()
      const host = runtime
        ? toRuntimeExecutionHostId(runtime)
        : parseExecutionHostId(worktree.hostId ?? LOCAL_EXECUTION_HOST_ID)?.id
      if (host) {
        rows.push({ id: worktree.id, hostId: host })
      }
    }
  }
  const first = rows[0]
  return rows.some((row) => row.id !== first.id || row.hostId !== first.hostId)
    ? 'ambiguous'
    : (first ?? null)
}
