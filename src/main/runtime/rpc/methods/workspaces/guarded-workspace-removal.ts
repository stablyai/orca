import type { RemoveWorktreeResult } from '../../../../../shared/worktree/create-types'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { RpcContext } from '../../core'
import type { RuntimeWorktreeRecord } from '../../../../../shared/worktree/catalog/runtime-worktree-contracts'
import {
  markWorkspaceWorkerRemoval,
  withRevalidatedWorkerScope
} from '../../../workspaces/lifecycle/workspace-worker-lifecycle'
import { OrchestrationError } from '../../../orchestration/orchestration-error'
import {
  folderIdOfSelector,
  normalizeWorkspaceSessionKeyToWorkspaceId
} from '../../../../../shared/workspace/identity/workspace-scope'
import type {
  LiveWorkerLocation,
  LiveWorkerWorktree
} from '../../../orchestration/db/worker-dispatch/live-workers-by-worktree'
import {
  readAgentSessionRecordStore,
  resolveLineageRunningSession
} from '../../../orchestration/addressing/session-lineage/structured-session-lineage'

type RemovalParent = Pick<RuntimeWorktreeRecord, 'id' | 'hostId' | 'childWorktreeIds'>

export async function guardedWorkspaceRemoval<T extends RemoveWorktreeResult>(
  context: RpcContext,
  selector: string,
  hostId: ExecutionHostId | undefined,
  force: boolean,
  remove: (parent: RemovalParent) => Promise<T>
) {
  const { runtime } = context
  // A unique folder can be forgotten even if its repositories do not share an execution host.
  const initial = folderIdOfSelector(selector)
    ? null
    : await runtime.showManagedWorktree(selector, hostId)
  const id = initial?.id ?? selector
  let release: (() => void) | undefined
  const prepare = async () => {
    const current =
      initial && (await runtime.showManagedWorktree(`id:${id}`, initial.hostId ?? hostId))
    if (current?.instanceId !== initial?.instanceId || current?.hostId !== initial?.hostId) {
      throw new Error('The workspace changed while preparing to remove it.')
    }
    // Unclassified admissions also honor the marker while the reader awaits; clear before unlocking on refusal.
    const unmark = markWorkspaceWorkerRemoval(runtime, id)
    const parent = current ?? { id, childWorktreeIds: [] }
    try {
      if (!force) {
        await refuseLiveChildren(context, parent)
      }
    } catch (error) {
      unmark()
      throw error
    }
    release = unmark
    return parent
  }
  try {
    const parent = await withRevalidatedWorkerScope(runtime, () => [id], prepare, id)
    const result = await remove(parent)
    return initial && force && !result.removing && !result.replacementCheckoutAtPath
      ? { ...result, detachedChildWorktreeIds: parent.childWorktreeIds }
      : result
  } finally {
    release?.()
  }
}

function locateWorker(
  runtime: RpcContext['runtime'],
  worker: Exclude<LiveWorkerWorktree, { startParentWorkspaceId: string | null }>
): LiveWorkerLocation | null {
  if (worker.worktreeId !== null) {
    return worker
  }
  if (worker.assigneeSessionId) {
    const session = resolveLineageRunningSession(
      readAgentSessionRecordStore(),
      worker.assigneeSessionId
    )
    if (session.kind !== 'unverifiable') {
      const { workspaceId, executionHostId } = session.record.location
      return {
        worktreeId: normalizeWorkspaceSessionKeyToWorkspaceId(workspaceId),
        hostId: executionHostId
      }
    }
  }
  const workspaceId =
    (worker.assigneePaneKey && runtime.getTerminalWorktreeIdForPaneKey(worker.assigneePaneKey)) ||
    (worker.assigneeHandle && runtime.getTerminalWorktreeIdForHandle(worker.assigneeHandle))
  return workspaceId
    ? { worktreeId: normalizeWorkspaceSessionKeyToWorkspaceId(workspaceId), hostId: worker.hostId }
    : null
}

async function refuseLiveChildren(
  { runtime, signal }: RpcContext,
  parent: RemovalParent
): Promise<void> {
  const workers = await runtime.readLiveWorkerWorktrees(signal)
  const directChildren = new Set(parent.childWorktreeIds)
  const children = new Set<string>()
  const matchesHost = (hostId: ExecutionHostId | null) =>
    hostId === null || parent.hostId == null || hostId === parent.hostId
  const isChild = (id: string) =>
    id !== parent.id &&
    (directChildren.has(id) || runtime.readWorkerWorkspaceScope(id).includes(parent.id))
  for (const worker of workers) {
    if ('startParentWorkspaceId' in worker) {
      const id = worker.startParentWorkspaceId
        ? normalizeWorkspaceSessionKeyToWorkspaceId(worker.startParentWorkspaceId)
        : null
      if (matchesHost(worker.hostId) && (!id || id === parent.id || isChild(id))) {
        throw new Error(
          'A worker start is in progress. Wait for it to finish starting or pass --force to remove this workspace.'
        )
      }
      continue
    }
    const location = locateWorker(runtime, worker)
    if (!location && matchesHost(worker.hostId)) {
      throw new Error(
        'Could not verify child worker activity. Use --force to remove the workspace anyway.'
      )
    }
    if (location && matchesHost(location.hostId) && isChild(location.worktreeId)) {
      children.add(location.worktreeId)
    }
  }
  if (children.size) {
    throw new OrchestrationError(
      'invalid_argument',
      `Children may have live workers (${[...children].join(', ')}). Stop their workers or use --force to detach them.`
    )
  }
}
