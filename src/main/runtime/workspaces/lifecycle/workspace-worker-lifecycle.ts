import type { CoordinatorRuntime } from '../../orchestration/coordinator/coordinator-runtime-contract'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { WorktreeTerminalMutationLock } from './worktree-terminal-mutation-lock'
import {
  LOCAL_EXECUTION_HOST_ID as LOCAL_HOST,
  toSshExecutionHostId as sshHost,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type { WorkerTerminalHostScope } from '../../../../shared/orchestration/workers/worker-terminal-host-scope'
import {
  composeWorktreeHostIdentity as hostKey,
  getExecutionHostIdFromWorktreeHostIdentity as hostOf,
  getWorktreeIdFromHostIdentity as idOf,
  isWorktreeHostIdentity as isHostKey
} from '../../../../shared/worktree/host-qualified-identity'
import {
  folderIdOfSelector as folderId,
  normalizeWorkspaceSessionKeyToWorkspaceId as bareId,
  workspaceKeyOfRow as rowKey
} from '../../../../shared/workspace/identity/workspace-scope'
import { pendingWorktreeRemovals as pending } from '../../../workspaces/removal/worktree-removal-table'
import { OrchestrationError } from '../../orchestration/orchestration-error'

export type WorkspaceRef = { id: string; hostId?: ExecutionHostId | null }
type Host = ExecutionHostId | null | undefined
type Owner = CoordinatorRuntime | { readWorkerWorkspaceScope(id: string, hostId?: Host): string[] }

const locks = new WeakMap<Owner, WorktreeTerminalMutationLock>()
const removing = new WeakMap<Owner, Set<string>>()

export const executionHostOfScope = (
  scope: WorkerTerminalHostScope | null | undefined
): ExecutionHostId | null =>
  !scope ? null : scope.kind === 'ssh' ? sshHost(scope.targetId) : LOCAL_HOST

export const lifecycleWorkspaceKey = (id: string, hostId?: Host): string => {
  const bare = bareId(id)
  return !hostId || folderId(bare) ? bare : hostKey(hostId, bare)
}

export function workerWorkspaceScope(
  store: Pick<
    RuntimeStore,
    'getWorkspaceLineage' | 'getWorktreeLineage' | 'getWorktreeMeta' | 'peekWorktreeMetaForHost'
  > | null,
  workspaceId: string,
  hostId?: Host
): string[] {
  const scope = new Set<string>()
  let id = bareId(workspaceId)
  let host: Host = folderId(id) ? undefined : hostId
  while (id) {
    const key = lifecycleWorkspaceKey(id, host)
    if (scope.has(key)) {
      break
    }
    scope.add(key)
    const raw = store?.getWorktreeMeta(id)
    if (host && raw && (raw.hostId ?? LOCAL_HOST) !== host) {
      break
    }
    const meta =
      host && store?.peekWorktreeMetaForHost ? store.peekWorktreeMetaForHost(id, host) : raw
    const ws = store?.getWorkspaceLineage?.(rowKey(id))
    const wt = store?.getWorktreeLineage?.(id)
    const ok = (inst?: string | null) => !inst || meta?.instanceId === inst
    const parent =
      (ws && ok(ws.childInstanceId) ? ws.parentWorkspaceKey : undefined) ??
      (wt && ok(wt.worktreeInstanceId) ? wt.parentWorktreeId : undefined)
    id = parent ? bareId(parent) : ''
    host = folderId(id) ? undefined : host
  }
  return [...scope]
}

const keyRemoving = (entries: ReadonlySet<string> | undefined, key: string): boolean =>
  entries?.has(key)
    ? true
    : isHostKey(key)
      ? hostOf(key) === LOCAL_HOST && pending.has(idOf(key))
      : !folderId(key) &&
        (pending.has(key) || [...(entries ?? [])].some((e) => isHostKey(e) && idOf(e) === key))

export const markWorkspaceWorkerRemoval = (runtime: Owner, key: string): (() => void) => {
  const entries = removing.get(runtime) ?? new Set<string>()
  removing.set(runtime, entries.add(key))
  return () => entries.delete(key)
}

export const admitWorkspaceWorker = <T>(
  runtime: CoordinatorRuntime & { readWorkerWorkspaceScope?(id: string, hostId?: Host): string[] },
  locate: () => WorkspaceRef | null | undefined,
  operation: () => T | Promise<T>
): Promise<T> =>
  withRevalidatedWorkerScope(
    runtime,
    () => {
      const r = locate()
      return !r
        ? []
        : (runtime.readWorkerWorkspaceScope?.(r.id, r.hostId) ?? [
            lifecycleWorkspaceKey(r.id, r.hostId)
          ])
    },
    operation
  )

/** Separate from PTY permits, which deletion and placement already take. */
export async function withRevalidatedWorkerScope<T>(
  runtime: Owner,
  readScope: () => string[],
  operation: () => T | Promise<T>,
  exclusive?: string
): Promise<T> {
  const original = readScope()
  const lock = locks.get(runtime) ?? new WorktreeTerminalMutationLock()
  locks.set(runtime, lock)
  const releases: (() => void)[] = []
  try {
    for (const k of [...new Set(original)].sort()) {
      releases.push(await lock.acquire(k, k === exclusive ? 'exclusive' : 'shared'))
    }
    if (original.join('\n') !== readScope().join('\n')) {
      throw new Error('The workspace moved while preparing this operation. Retry it.')
    }
    const entries = removing.get(runtime)
    if (
      original.length
        ? original.some((k) => keyRemoving(entries, k))
        : entries?.size || pending.size
    ) {
      throw new OrchestrationError(
        'invalid_argument',
        'This workspace is being removed. Wait for removal to finish before starting or moving work here.',
        { effectsApplied: false }
      )
    }
    return await operation()
  } finally {
    releases.toReversed().forEach((r) => r())
  }
}
