// Event-driven sync of host-scoped durable worktree lifecycle states (settled workers & linked bot items)
// so sidebar badges agree with `worktree.ps` without polling.
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { AGENT_ACTIVITY_WORKTREE_LIFECYCLE_METHOD } from '#shared/rpc-contract/agent-activity/agent-activity-params'
import { isPlainRecord } from '#shared/validation/plain-record'
import {
  composeWorktreeHostIdentity,
  parseWorktreeHostIdentity
} from '#shared/worktree/host-qualified-identity'
import type {
  WorktreeDurableLifecycleEntry,
  WorktreeDurableLifecycleSnapshot
} from '#shared/worktree/row-display/worktree-work-state'
import { onBotsChanged } from '@/lib/bots-changed-window-event'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import { isRemovedRuntimeEnvironmentId } from '@/store/host-catalog/removed-runtime-host-rows'
import { getRuntimeEnvironmentConnectionGeneration } from '@/store/slices/runtime-status/runtime-status-connection-generation'
import type { AppState } from '@/store/types'

type LifecycleStoreHandle = {
  getState: () => Pick<AppState, 'removedRuntimeEnvironmentIds' | 'setDurableWorktreeLifecycle'>
}

type HostSyncState = {
  reading: boolean
  queued: boolean
  unsupportedAt: number | null
}

const CHANGE_DEBOUNCE_MS = 250
const MAX_ENTRIES = 2_000
const hostStates = new Map<ExecutionHostId, HostSyncState>()
const changeTimers = new Map<ExecutionHostId, ReturnType<typeof setTimeout>>()
let boundStore: LifecycleStoreHandle | null = null

function isRemovedHost(hostId: ExecutionHostId): boolean {
  const parsed = parseExecutionHostId(hostId)
  if (!parsed || parsed.kind !== 'runtime') {
    return false
  }
  const removed = boundStore?.getState().removedRuntimeEnvironmentIds
  return removed !== undefined && isRemovedRuntimeEnvironmentId(parsed.environmentId, removed)
}

function parseEntry(raw: unknown): WorktreeDurableLifecycleEntry | null {
  if (!isPlainRecord(raw)) {
    return null
  }
  if (raw.state !== 'completed' && raw.state !== 'vetoed') {
    return null
  }
  const completionReason =
    raw.completionReason === 'worker_done' || raw.completionReason === 'linked_item_done'
      ? raw.completionReason
      : undefined
  const createdAt =
    typeof raw.createdAt === 'number' && Number.isFinite(raw.createdAt) ? raw.createdAt : undefined
  return {
    state: raw.state,
    ...(completionReason ? { completionReason } : {}),
    ...(createdAt !== undefined ? { createdAt } : {})
  }
}

/** Validates and re-keys a host's lifecycle snapshot (`local|<id>` -> `<runtimeHost>|<id>` for paired servers). */
export function parseWorktreeLifecycleSnapshot(
  result: unknown,
  producerHost: ExecutionHostId
): WorktreeDurableLifecycleSnapshot | null {
  if (!isPlainRecord(result) || !isPlainRecord(result.entries)) {
    return null
  }
  const unavailable = result.unavailable === true
  const entries: Record<string, WorktreeDurableLifecycleEntry> = {}
  let count = 0
  for (const [rawKey, rawValue] of Object.entries(result.entries)) {
    if (count >= MAX_ENTRIES) {
      break
    }
    const parsedEntry = parseEntry(rawValue)
    if (!parsedEntry) {
      continue
    }
    const identity = parseWorktreeHostIdentity(rawKey)
    let key = rawKey
    if (identity && producerHost !== LOCAL_EXECUTION_HOST_ID) {
      const separator = identity.indexOf('|')
      if (separator > 0 && identity.slice(0, separator) === LOCAL_EXECUTION_HOST_ID) {
        key = composeWorktreeHostIdentity(producerHost, identity.slice(separator + 1))
      }
    }
    entries[key] = parsedEntry
    count += 1
  }
  return unavailable ? { entries, unavailable: true } : { entries }
}

function targetForHost(
  hostId: ExecutionHostId
): { kind: 'local' } | { kind: 'environment'; environmentId: string } | null {
  if (hostId === LOCAL_EXECUTION_HOST_ID) {
    return { kind: 'local' }
  }
  const parsed = parseExecutionHostId(hostId)
  return parsed?.kind === 'runtime'
    ? { kind: 'environment', environmentId: parsed.environmentId }
    : null
}

async function readHostLifecycle(hostId: ExecutionHostId, state: HostSyncState): Promise<void> {
  if (!boundStore || isRemovedHost(hostId)) {
    hostStates.delete(hostId)
    return
  }
  const target = targetForHost(hostId)
  if (!target) {
    return
  }
  state.reading = true
  try {
    const result = await callRuntimeRpc<unknown>(
      target,
      AGENT_ACTIVITY_WORKTREE_LIFECYCLE_METHOD,
      {},
      { suppressFeatureInteraction: true, background: true }
    )
    if (boundStore && !isRemovedHost(hostId)) {
      const snapshot = parseWorktreeLifecycleSnapshot(result, hostId)
      if (snapshot) {
        boundStore.getState().setDurableWorktreeLifecycle(hostId, snapshot)
      }
    }
  } catch (error) {
    if (
      target.kind === 'environment' &&
      error instanceof RuntimeRpcCallError &&
      error.code === 'method_not_found'
    ) {
      state.unsupportedAt = getRuntimeEnvironmentConnectionGeneration(target.environmentId)
    }
  } finally {
    state.reading = false
  }
  if (isRemovedHost(hostId)) {
    hostStates.delete(hostId)
    return
  }
  if (state.unsupportedAt === null && state.queued) {
    state.queued = false
    void readHostLifecycle(hostId, state)
  }
}

/** Immediately refreshes one host's durable worktree lifecycle snapshot, coalescing overlaps. */
export function refreshWorktreeLifecycle(hostId: ExecutionHostId): void {
  const target = targetForHost(hostId)
  if (!target) {
    return
  }
  let state = hostStates.get(hostId)
  if (!state) {
    state = { reading: false, queued: false, unsupportedAt: null }
    hostStates.set(hostId, state)
  }
  if (target.kind === 'environment' && state.unsupportedAt !== null) {
    if (state.unsupportedAt === getRuntimeEnvironmentConnectionGeneration(target.environmentId)) {
      return
    }
    state.unsupportedAt = null
  }
  if (state.reading) {
    state.queued = true
    return
  }
  void readHostLifecycle(hostId, state)
}

/** Debounces bursts of dispatch or bot-item mutations into a single host snapshot read. */
export function noteWorktreeLifecycleChanged(hostId: ExecutionHostId): void {
  if (!targetForHost(hostId)) {
    return
  }
  clearTimeout(changeTimers.get(hostId))
  changeTimers.set(
    hostId,
    setTimeout(() => {
      changeTimers.delete(hostId)
      refreshWorktreeLifecycle(hostId)
    }, CHANGE_DEBOUNCE_MS)
  )
}

/** Subscribes to bot-item and worker change events across all hosts and hydrates local state once. */
export function installWorktreeLifecycleSync(store: LifecycleStoreHandle): () => void {
  boundStore = store
  refreshWorktreeLifecycle(LOCAL_EXECUTION_HOST_ID)
  const unsubscribeBots = onBotsChanged(
    (hostId) => noteWorktreeLifecycleChanged(hostId),
    undefined,
    { kinds: ['items', 'workers'] }
  )
  return () => {
    if (boundStore === store) {
      boundStore = null
    }
    unsubscribeBots()
    for (const timer of changeTimers.values()) {
      clearTimeout(timer)
    }
    changeTimers.clear()
  }
}
