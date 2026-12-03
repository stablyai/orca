import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { RpcContext } from '../../core'
import type { RuntimeWorktreeRecord } from '../../../../../shared/worktree/catalog/runtime-worktree-contracts'
import {
  markWorkspaceWorkerRemoval,
  withWorkspaceWorkerLifecycle
} from '../../../workspaces/lifecycle/workspace-worker-lifecycle'
import { OrchestrationError } from '../../../orchestration/orchestration-error'
import {
  folderIdOfSelector,
  normalizeWorkspaceSessionKeyToWorkspaceId,
  workspaceKeyOfRow
} from '../../../../../shared/workspace/identity/workspace-scope'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import type {
  LiveWorkerLocation,
  LiveWorkerWorktree
} from '../../../orchestration/db/worker-dispatch/live-workers-by-worktree'
import {
  readAgentSessionRecordStore,
  resolveLineageRunningSession
} from '../../../orchestration/addressing/session-lineage/structured-session-lineage'

export async function guardedWorkspaceRemoval<T>(
  context: RpcContext,
  selector: string,
  hostId: ExecutionHostId | undefined,
  force: boolean,
  remove: (target: RuntimeWorktreeRecord) => Promise<T>
): Promise<T> {
  const { runtime } = context
  const show = () => runtime.showManagedWorktree(selector, hostId, { matchFolders: true })
  const initial = await show()
  const release = await withWorkspaceWorkerLifecycle(runtime, initial.id, async () => {
    const parent = await show()
    if (
      parent.id !== initial.id ||
      parent.instanceId !== initial.instanceId ||
      parent.hostId !== initial.hostId
    ) {
      throw new Error('The workspace changed while preparing to remove it.')
    }
    if (!force) {
      const children = await liveChildWorktreeIds(context, parent)
      if (!children) {
        throw new Error(
          'Could not verify child worker activity. Use --force to remove the workspace anyway.'
        )
      }
      if (children.length) {
        throw new OrchestrationError(
          'invalid_argument',
          `Children may have live workers (${children.join(', ')}). Stop their workers or use --force to detach them.`
        )
      }
    }
    return markWorkspaceWorkerRemoval(runtime, parent.id)
  })
  try {
    return await remove(initial)
  } finally {
    release()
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
      const { location } = session.record
      return {
        worktreeId: normalizeWorkspaceSessionKeyToWorkspaceId(location.workspaceId),
        hostId: location.executionHostId
      }
    }
  }
  const workspaceId =
    (worker.assigneePaneKey && runtime.getTerminalWorktreeIdForPaneKey(worker.assigneePaneKey)) ||
    (worker.assigneeHandle && runtime.getTerminalWorktreeIdForHandle(worker.assigneeHandle))
  return workspaceId
    ? {
        worktreeId: normalizeWorkspaceSessionKeyToWorkspaceId(workspaceId),
        hostId: worker.hostId
      }
    : null
}

async function liveChildWorktreeIds(
  { runtime, signal }: RpcContext,
  parent: Pick<RuntimeWorktreeRecord, 'id' | 'hostId' | 'childWorktreeIds'>
): Promise<string[] | undefined> {
  const isFolder = folderIdOfSelector(parent.id) !== undefined
  const workers = await runtime.readLiveWorkerWorktrees(
    isFolder ? undefined : parent.childWorktreeIds,
    signal
  )
  const locations: LiveWorkerLocation[] = []
  let locationUnverified = false
  for (const worker of workers) {
    if ('startParentWorkspaceId' in worker) {
      if (
        (worker.hostId === null || parent.hostId == null || worker.hostId === parent.hostId) &&
        (!worker.startParentWorkspaceId ||
          normalizeWorkspaceSessionKeyToWorkspaceId(worker.startParentWorkspaceId) === parent.id)
      ) {
        throw new Error(
          'A worker start is in progress. Wait for it to finish starting or pass --force to remove this workspace.'
        )
      }
      continue
    }
    const location = locateWorker(runtime, worker)
    if (!location) {
      locationUnverified = true
    } else {
      locations.push(location)
    }
  }
  if (locationUnverified) {
    return undefined
  }
  if (isFolder) {
    const store = runtime.requireStore()
    const children = new Set<string>()
    for (const { worktreeId, hostId } of locations) {
      const link = store.getWorkspaceLineage?.(workspaceKeyOfRow(worktreeId))
      if (link?.parentWorkspaceKey === parent.id) {
        const child = store.getWorktreeMeta(worktreeId)
        if (
          link.childInstanceId === child?.instanceId &&
          (hostId === null || (child?.hostId ?? LOCAL_EXECUTION_HOST_ID) === hostId)
        ) {
          children.add(worktreeId)
        }
      }
    }
    return [...children]
  }
  const activeOnHost = new Set(
    locations
      .filter(({ hostId }) => hostId === null || parent.hostId == null || hostId === parent.hostId)
      .map(({ worktreeId }) => worktreeId)
  )
  return parent.childWorktreeIds.filter((id) => activeOnHost.has(id))
}
