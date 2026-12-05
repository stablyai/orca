import { throwIfSignalAborted } from '../../../../../shared/concurrency/abort-signal-reason'
import type { RemoveWorktreeResult } from '../../../../../shared/worktree/create-types'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { RpcContext } from '../../core'
import type { RuntimeWorktreeRecord } from '../../../../../shared/worktree/catalog/runtime-worktree-contracts'
import {
  lifecycleWorkspaceKey,
  markWorkspaceWorkerRemoval,
  withRevalidatedWorkerScope
} from '../../../workspaces/lifecycle/workspace-worker-lifecycle'
import { OrchestrationError } from '../../../orchestration/orchestration-error'
import {
  folderIdOfSelector,
  normalizeWorkspaceSessionKeyToWorkspaceId as bareId
} from '../../../../../shared/workspace/identity/workspace-scope'
import type {
  LiveWorkerLocation,
  LiveWorkerWorktree
} from '../../../orchestration/db/worker-dispatch/live-workers-by-worktree'
import {
  readAgentSessionRecordStore,
  resolveLineageRunningSession
} from '../../../orchestration/addressing/session-lineage/structured-session-lineage'
import type { RuntimeWorktreeRemovalTarget } from '../../../workspaces/catalog/runtime-worktree-selection'
import type { ScopedRemovalLineage } from '../../../workspaces/catalog/scoped-worktree-row-resolution'

type RemovalParent = Pick<RuntimeWorktreeRecord, 'id' | 'hostId' | 'childWorktreeIds'>

export async function guardedWorkspaceRemoval<T extends RemoveWorktreeResult>(
  context: RpcContext,
  selector: string,
  hostId: ExecutionHostId | undefined,
  force: boolean,
  remove: (parent: RemovalParent | null, target?: RuntimeWorktreeRemovalTarget) => Promise<T>,
  validateSelection?: (target: RuntimeWorktreeRemovalTarget) => void
) {
  const { runtime, signal } = context
  throwIfSignalAborted(signal)
  // A unique folder can be forgotten even if its repositories do not share an execution host.
  const lineage: { read?: Parameters<ScopedRemovalLineage>[0] } = {}
  const pinned = folderIdOfSelector(selector)
    ? null
    : await runtime.resolveWorktreeRemovalTarget(
        selector,
        hostId,
        (read) => {
          lineage.read = read
        },
        { validateSelection }
      )
  if (pinned) {
    validateSelection?.(pinned)
  }
  const initial = pinned?.registered ?? null
  const id = pinned?.id ?? selector
  const selectedHost = initial?.hostId ?? hostId
  const parentKey = lifecycleWorkspaceKey(id, selectedHost)
  let release: (() => void) | undefined
  const prepare = async () => {
    if (pinned?.instanceId) {
      runtime.assertWorkerWorkspaceCurrent({
        id,
        hostId: selectedHost,
        instanceId: pinned.instanceId
      })
    }
    const current = lineage.read ? await lineage.read() : initial
    throwIfSignalAborted(signal)
    if (pinned && !current && !force) {
      throw new Error('selector_not_found')
    }
    if (
      current &&
      initial &&
      (current.id !== initial.id ||
        current.instanceId !== initial.instanceId ||
        current.hostId !== initial.hostId)
    ) {
      throw new Error('The workspace changed while preparing to remove it.')
    }
    // Unclassified admissions also honor the marker while the reader awaits; clear before unlocking on refusal.
    const parent = current ?? { id, hostId: selectedHost, childWorktreeIds: [] }
    const unmark = markWorkspaceWorkerRemoval(runtime, parentKey)
    try {
      if (!force) {
        await refuseLiveChildren(context, parent, parentKey)
      }
    } catch (error) {
      unmark()
      throw error
    }
    release = unmark
    return parent
  }
  try {
    const parent = await withRevalidatedWorkerScope(
      runtime,
      () => [parentKey],
      prepare,
      parentKey,
      signal
    )
    throwIfSignalAborted(signal)
    const result = await remove(parent, pinned ?? undefined)
    return initial && force && !result.removing && !result.replacementCheckoutAtPath
      ? { ...result, detachedChildWorktreeIds: parent.childWorktreeIds }
      : result
  } finally {
    release?.()
  }
}

function locateWorker(
  runtime: RpcContext['runtime'],
  w: Exclude<LiveWorkerWorktree, { startParentWorkspaceId: string | null }>
): LiveWorkerLocation | null {
  if (w.worktreeId !== null) {
    return w
  }
  const s = w.assigneeSessionId
    ? resolveLineageRunningSession(readAgentSessionRecordStore(), w.assigneeSessionId)
    : null
  if (s && s.kind !== 'unverifiable') {
    const { workspaceId, executionHostId } = s.record.location
    return { worktreeId: bareId(workspaceId), hostId: executionHostId }
  }
  const id =
    (w.assigneePaneKey && runtime.getTerminalWorktreeIdForPaneKey(w.assigneePaneKey)) ||
    (w.assigneeHandle && runtime.getTerminalWorktreeIdForHandle(w.assigneeHandle))
  return id ? { worktreeId: bareId(id), hostId: w.hostId } : null
}

async function refuseLiveChildren(
  { runtime, signal }: RpcContext,
  parent: RemovalParent,
  parentKey: string
): Promise<void> {
  const workers = await runtime.readLiveWorkerWorktrees(signal)
  const direct = new Set(parent.childWorktreeIds)
  const children = new Set<string>()
  const hostOk = (h: ExecutionHostId | null) => !h || !parent.hostId || h === parent.hostId
  const isChild = (id: string, h: ExecutionHostId | null) =>
    id !== parent.id &&
    (direct.has(id) || runtime.readWorkerWorkspaceScope(id, h ?? parent.hostId).includes(parentKey))
  for (const w of workers) {
    if ('startParentWorkspaceId' in w) {
      const id = w.startParentWorkspaceId ? bareId(w.startParentWorkspaceId) : null
      if (hostOk(w.hostId) && (!id || id === parent.id || isChild(id, w.hostId))) {
        throw new Error(
          'A worker start is in progress. Wait for it to finish starting or pass --force to remove this workspace.'
        )
      }
      continue
    }
    const loc = locateWorker(runtime, w)
    if (!loc && hostOk(w.hostId)) {
      throw new Error(
        'Could not verify child worker activity. Use --force to remove the workspace anyway.'
      )
    }
    if (loc && hostOk(loc.hostId) && isChild(loc.worktreeId, loc.hostId)) {
      children.add(loc.worktreeId)
    }
  }
  if (children.size) {
    throw new OrchestrationError(
      'invalid_argument',
      `Children may have live workers (${[...children].join(', ')}). Stop their workers or use --force to detach them.`
    )
  }
}
