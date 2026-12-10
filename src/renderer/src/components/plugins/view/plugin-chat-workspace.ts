import type { AppState } from '@/store/types'
import {
  composeWorktreeHostIdentity,
  getWorktreeIdFromHostIdentity,
  isWorktreeHostIdentity
} from '../../../../../shared/worktree/host-qualified-identity'
import { parseWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import { getFolderWorkspaceHostId } from '../../../../../shared/folder-workspaces/folder-workspace-host-id'
import { isWorktreeRetiredByRemoval } from '../../../../../shared/worktree/removal/removal-visibility'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'

export type PluginChatWorkspace = { id: string; hostId: ExecutionHostId }

export function resolvePluginChatWorkspace(
  state: Pick<AppState, 'worktreesByRepo' | 'folderWorkspaces' | 'projectGroups'>,
  id: string
): PluginChatWorkspace | 'ambiguous' | null {
  const qualified = isWorktreeHostIdentity(id)
  const workspaceId = qualified ? getWorktreeIdFromHostIdentity(id) : id
  const scope = parseWorkspaceKey(workspaceId)
  const rows: PluginChatWorkspace[] = []
  if (scope?.type === 'folder') {
    for (const folder of selectFolderWorkspaces(state)) {
      if (folder.id !== scope.folderWorkspaceId) {
        continue
      }
      const hostId = getFolderWorkspaceHostId(folder, state.projectGroups)
      if (!qualified || composeWorktreeHostIdentity(hostId, workspaceId) === id) {
        rows.push({ id: workspaceId, hostId })
      }
    }
  } else {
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
  }
  const first = rows[0]
  return rows.some((row) => row.id !== first.id || row.hostId !== first.hostId)
    ? 'ambiguous'
    : (first ?? null)
}
