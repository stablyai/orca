import type { ExecutionHostId } from '../../shared/execution-host/execution-host'
import type { FolderWorkspace } from '../../shared/folder-workspaces/folder-workspace-types'
import type { TaskWorkspacePlacement } from '../../shared/rpc-contract/orchestration/task-workspace-routing-params'
import { worktreeWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { isWorktreeRetiredByRemoval } from '../../shared/worktree/removal/removal-visibility'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { workspaceMatchesBotTask, type BotTaskReference } from './bot-task-workspace-reference'

export type TaskWorkspaceChildRuntime = Pick<
  OrcaRuntimeService,
  'listWorkspaceLineage' | 'findWorkspaceReferences' | 'showManagedWorktree'
>
export type TaskFolder = { row: FolderWorkspace; group: TaskWorkspacePlacement['group'] }

export function isTaskChild(
  row: Awaited<ReturnType<TaskWorkspaceChildRuntime['showManagedWorktree']>>,
  folder: TaskFolder
): boolean {
  const lineage = row.workspaceLineage
  return (
    row.hostId === folder.group.hostId &&
    !row.isArchived &&
    !row.isBare &&
    !isWorktreeRetiredByRemoval(row) &&
    lineage?.parentWorkspaceKey === `folder:${folder.row.id}` &&
    (!lineage.parentInstanceId || lineage.parentInstanceId === folder.row.id) &&
    (!lineage.childInstanceId || lineage.childInstanceId === row.instanceId)
  )
}

export async function showChild(
  runtime: TaskWorkspaceChildRuntime,
  selector: string,
  hostId: ExecutionHostId
) {
  try {
    return await runtime.showManagedWorktree(selector, hostId)
  } catch (error) {
    if (!(error instanceof Error) || error.message !== 'selector_not_found') {
      throw error
    }
    return undefined
  }
}

export async function foldersLinkedByChildren(
  runtime: TaskWorkspaceChildRuntime,
  reference: BotTaskReference,
  folders: readonly TaskFolder[]
): Promise<TaskFolder[]> {
  const lineage = await runtime.listWorkspaceLineage()
  const { matches } = await runtime.findWorkspaceReferences({
    query: reference.url,
    limit: Number.MAX_SAFE_INTEGER
  })
  const found = new Set<TaskFolder>()
  for (const { workspace } of matches) {
    if (workspace.kind !== 'worktree' || !workspace.hostId) {
      continue
    }
    const parent = lineage[worktreeWorkspaceKey(workspace.id)]?.parentWorkspaceKey
    const folder = folders.find(
      ({ row, group }) => parent === `folder:${row.id}` && group.hostId === workspace.hostId
    )
    if (folder && !found.has(folder)) {
      const row = await showChild(runtime, `id:${workspace.id}`, workspace.hostId)
      if (row && isTaskChild(row, folder) && workspaceMatchesBotTask(row, reference)) {
        found.add(folder)
      }
    }
  }
  return [...found]
}
