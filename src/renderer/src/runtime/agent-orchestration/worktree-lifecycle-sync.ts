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
import { getRuntimeEnvironmentRevision } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { isRemovedRuntimeEnvironmentId } from '@/store/host-catalog/removed-runtime-host-rows'
import { getRuntimeEnvironmentConnectionGeneration } from '@/store/slices/runtime-status/runtime-status-connection-generation'
import type { AppState } from '@/store/types'

type LifecycleStoreHandle = {
  getState: () => Pick<AppState, 'removedRuntimeEnvironmentIds' | 'setDurableWorktreeLifecycle'>
}

type HostSyncState = {
  epoch: number
  reading: boolean
  readingGen: number | null
  readingRevision: number | undefined
  queued: boolean
  unsupportedAt: number | null
  unsupportedRevision: number | undefined
}

const CHANGE_DEBOUNCE_MS = 250
const MAX_ENTRIES = 2_000
const hostStates = new Map<ExecutionHostId, HostSyncState>()
const changeTimers = new Map<ExecutionHostId, ReturnType<typeof setTimeout>>()
let boundStore: LifecycleStoreHandle | null = null

function createHostSyncState(): HostSyncState {
  return {
    epoch: 0,
    reading: false,
    readingGen: null,
    readingRevision: undefined,
    queued: false,
    unsupportedAt: null,
    unsupportedRevision: undefined
  }
}

function isRemovedHost(hostId: ExecutionHostId, store: LifecycleStoreHandle | null): boolean {
  const parsed = parseExecutionHostId(hostId)
  if (!parsed || parsed.kind !== 'runtime') {
    return false
  }
  const removed = store?.getState().removedRuntimeEnvironmentIds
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
  const instanceId =
    typeof raw.instanceId === 'string' && raw.instanceId.length > 0 ? raw.instanceId : undefined
  return {
    state: raw.state,
    ...(completionReason ? { completionReason } : {}),
    ...(createdAt !== undefined ? { createdAt } : {}),
    ...(instanceId !== undefined ? { instanceId } : {})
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
  const rawEntries = Object.entries(result.entries)
  // Fail closed instead of silently truncating entries (dropping a veto would falsely complete rows).
  if (rawEntries.length > MAX_ENTRIES) {
    return { entries: {}, unavailable: true }
  }
  const entries: Record<string, WorktreeDurableLifecycleEntry> = {}
  for (const [rawKey, rawValue] of rawEntries) {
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

/** Retires in-flight sync state and pending timers for a removed or replaced paired host. */
export function resetWorktreeLifecycleHost(hostId: ExecutionHostId): void {
  const timer = changeTimers.get(hostId)
  if (timer !== undefined) {
    clearTimeout(timer)
    changeTimers.delete(hostId)
  }
  const existing = hostStates.get(hostId)
  if (existing) {
    existing.epoch += 1
    hostStates.delete(hostId)
  }
}

async function readHostLifecycle(hostId: ExecutionHostId, state: HostSyncState): Promise<void> {
  const requestStore = boundStore
  if (!requestStore || isRemovedHost(hostId, requestStore)) {
    if (hostStates.get(hostId) === state) {
      hostStates.delete(hostId)
    }
    return
  }
  const target = targetForHost(hostId)
  if (!target) {
    return
  }
  const requestEpoch = state.epoch
  const requestGen =
    target.kind === 'environment'
      ? getRuntimeEnvironmentConnectionGeneration(target.environmentId)
      : null
  const requestRevision =
    target.kind === 'environment' ? getRuntimeEnvironmentRevision(target.environmentId) : undefined
  const isSameSlot = (): boolean => hostStates.get(hostId) === state && state.epoch === requestEpoch
  const isSameGeneration = (): boolean =>
    target.kind !== 'environment' ||
    (getRuntimeEnvironmentConnectionGeneration(target.environmentId) === requestGen &&
      getRuntimeEnvironmentRevision(target.environmentId) === requestRevision)
  const isCurrent = (): boolean =>
    boundStore === requestStore &&
    isSameSlot() &&
    !isRemovedHost(hostId, requestStore) &&
    isSameGeneration()

  state.reading = true
  state.readingGen = requestGen
  state.readingRevision = requestRevision
  try {
    const result = await callRuntimeRpc<unknown>(
      target,
      AGENT_ACTIVITY_WORKTREE_LIFECYCLE_METHOD,
      {},
      { suppressFeatureInteraction: true, background: true }
    )
    if (isCurrent()) {
      const snapshot = parseWorktreeLifecycleSnapshot(result, hostId)
      // Invalid replies clear stale completed state (fail closed) instead of leaving green badges behind.
      requestStore
        .getState()
        .setDurableWorktreeLifecycle(hostId, snapshot ?? { entries: {}, unavailable: true })
    }
  } catch (error) {
    if (isCurrent()) {
      if (
        target.kind === 'environment' &&
        error instanceof RuntimeRpcCallError &&
        error.code === 'method_not_found'
      ) {
        // Clear any earlier transient `unavailable` snapshot so older hosts fall back cleanly to live panes.
        requestStore.getState().setDurableWorktreeLifecycle(hostId, null)
        state.unsupportedAt = requestGen
        state.unsupportedRevision = requestRevision
      } else {
        // Transient RPC errors fail closed so reopened items or failed refreshes cannot leave stale completion behind.
        requestStore
          .getState()
          .setDurableWorktreeLifecycle(hostId, { entries: {}, unavailable: true })
      }
    }
  } finally {
    if (isSameSlot()) {
      state.reading = false
      state.readingGen = null
      state.readingRevision = undefined
    }
  }
  if (!isSameSlot() || boundStore !== requestStore) {
    return
  }
  if (isRemovedHost(hostId, requestStore)) {
    hostStates.delete(hostId)
    return
  }
  if (state.queued) {
    const generationMoved = !isSameGeneration()
    if (generationMoved) {
      state.unsupportedAt = null
      state.unsupportedRevision = undefined
    }
    if (state.unsupportedAt === null) {
      state.queued = false
      void readHostLifecycle(hostId, state)
    }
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
    state = createHostSyncState()
    hostStates.set(hostId, state)
  }
  if (target.kind === 'environment') {
    const currentGen = getRuntimeEnvironmentConnectionGeneration(target.environmentId)
    const currentRevision = getRuntimeEnvironmentRevision(target.environmentId)
    if (
      state.reading &&
      (state.readingGen !== currentGen || state.readingRevision !== currentRevision)
    ) {
      // Supersede stale in-flight requests from an earlier paired-server generation immediately.
      state.epoch += 1
      state.reading = false
      state.readingGen = null
      state.readingRevision = undefined
      state.queued = false
      state.unsupportedAt = null
      state.unsupportedRevision = undefined
    }
    if (state.unsupportedAt !== null) {
      if (state.unsupportedAt === currentGen && state.unsupportedRevision === currentRevision) {
        return
      }
      state.unsupportedAt = null
      state.unsupportedRevision = undefined
    }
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
      for (const state of hostStates.values()) {
        state.epoch += 1
      }
      hostStates.clear()
    }
    unsubscribeBots()
    for (const timer of changeTimers.values()) {
      clearTimeout(timer)
    }
    changeTimers.clear()
  }
}
