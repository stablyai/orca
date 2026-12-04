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
import { worktreeIdentityKey } from '../../../../shared/worktree/id'

export type WorkspaceRef = { id: string; hostId?: ExecutionHostId | null }
type Host = ExecutionHostId | null | undefined
type Owner = CoordinatorRuntime | { readWorkerWorkspaceScope(id: string, hostId?: Host): string[] }

const locks = new WeakMap<Owner, WorktreeTerminalMutationLock>()
type RemovalMarkers = { keys: Set<string>; rawIds: Map<string, number> }
const removing = new WeakMap<Owner, RemovalMarkers>()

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

const keyRemoving = (
  markers: RemovalMarkers | undefined,
  { key, id, scoped, hostId }: ReturnType<typeof classifyScopeKey>
): boolean =>
  markers?.keys.has(key) ||
  (scoped
    ? hostId === LOCAL_HOST && pending.has(id)
    : !folderId(id) && (pending.has(id) || markers?.rawIds.has(id) === true))

export const markWorkspaceWorkerRemoval = (runtime: Owner, key: string): (() => void) => {
  const markers = removing.get(runtime) ?? {
    keys: new Set<string>(),
    rawIds: new Map<string, number>()
  }
  removing.set(runtime, markers)
  const { keys, rawIds } = markers
  const rawId = isHostKey(key) ? idOf(key) : undefined
  if (rawId !== undefined && !keys.has(key)) {
    rawIds.set(rawId, (rawIds.get(rawId) ?? 0) + 1)
  }
  keys.add(key)
  return () => {
    if (keys.delete(key) && rawId !== undefined) {
      const count = rawIds.get(rawId) ?? 0
      if (count > 1) {
        rawIds.set(rawId, count - 1)
      } else {
        rawIds.delete(rawId)
      }
    }
  }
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

// A host-pinned selector can spell the same checkout path differently from its catalog row.
function classifyScopeKey(key: string) {
  const scoped = isHostKey(key)
  const id = scoped ? idOf(key) : key
  const hostId = scoped ? hostOf(key) : undefined
  const normalizedId = worktreeIdentityKey(id)
  return { key, id, scoped, hostId, lockKey: scoped ? hostKey(hostId, normalizedId) : normalizedId }
}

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
    const scope = [...new Set(original)].map(classifyScopeKey)
    const exclusiveKey =
      exclusive === undefined
        ? undefined
        : (scope.find(({ key }) => key === exclusive) ?? classifyScopeKey(exclusive)).lockKey
    for (const key of [...new Set(scope.map(({ lockKey }) => lockKey))].sort()) {
      releases.push(await lock.acquire(key, key === exclusiveKey ? 'exclusive' : 'shared'))
    }
    if (original.join('\n') !== readScope().join('\n')) {
      throw new Error('The workspace moved while preparing this operation. Retry it.')
    }
    const markers = removing.get(runtime)
    if (
      scope.length
        ? scope.some((key) => keyRemoving(markers, key))
        : markers?.keys.size || pending.size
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
