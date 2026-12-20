/** Chat naming runs on the host, so a paired remote host follows this desktop's Antigravity naming switch. */
import { HOST_ANTIGRAVITY_CHAT_NAMING_SETTING_RUNTIME_CAPABILITY } from '../../../../shared/remote-runtime/protocol/orcad-runtime-capabilities'
import type { RuntimeRpcResponse } from '../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { runKeyedSerializedOperation } from '../../../../shared/concurrency/keyed-serialized-operations'
import { resolveHostOwnedSetting } from '../../../../shared/settings/host-owned-settings'
import {
  createWslOrcadHostPushQueue,
  pushToWslOrcadHostWithRetry,
  WSL_HOST_PUSH_RETRY_DELAYS_MS
} from '../../../wsl/orcad/wsl-orcad-host-push-retry'

const queue = createWslOrcadHostPushQueue()

const HOST_FALLBACK = resolveHostOwnedSetting({}, 'antigravityChatNaming')

export type PersistedRemoteRuntimeHostChatNamingPushState = NonNullable<
  GlobalSettings['remoteHostChatNamingPushState']
>

/** Per-host last agreed value, divergence flag, unresolved push intent, and its uncertainty; persisted so restarts keep all of them. */
export type RemoteRuntimeHostChatNamingPushState = {
  snapshots: Map<string, boolean>
  divergentHosts: Set<string>
  pendingIntents: Map<string, boolean>
  uncertainHosts: Set<string>
  /** Hosts whose loaded pending intent was promoted to uncertain here; not yet published to settings. */
  promotedUncertainHosts: readonly string[]
  onChange?: () => void
  isCurrent?: () => boolean
  /** Durably flushes the persisted state; awaited before an RPC may rely on a recorded intent. */
  persist?: () => Promise<void>
}

export function createRemoteRuntimeHostChatNamingPushState(
  persisted: PersistedRemoteRuntimeHostChatNamingPushState = {},
  onChange?: () => void
): RemoteRuntimeHostChatNamingPushState {
  const snapshots = new Map<string, boolean>()
  const divergentHosts = new Set<string>()
  const pendingIntents = new Map<string, boolean>()
  const uncertainHosts = new Set<string>()
  for (const [environmentId, entry] of Object.entries(persisted)) {
    if (typeof entry?.snapshot === 'boolean') {
      snapshots.set(environmentId, entry.snapshot)
    }
    if (entry?.divergent === true) {
      divergentHosts.add(environmentId)
    }
    if (typeof entry?.pending === 'boolean') {
      pendingIntents.set(environmentId, entry.pending)
    }
    if (entry?.uncertain === true) {
      uncertainHosts.add(environmentId)
    }
  }
  // A pending intent with no recorded outcome may already have been applied before a crash.
  const promotedUncertainHosts: string[] = []
  for (const environmentId of pendingIntents.keys()) {
    if (!divergentHosts.has(environmentId) && !uncertainHosts.has(environmentId)) {
      uncertainHosts.add(environmentId)
      promotedUncertainHosts.push(environmentId)
    }
  }
  return {
    snapshots,
    divergentHosts,
    pendingIntents,
    uncertainHosts,
    promotedUncertainHosts,
    onChange
  }
}

export function serializeRemoteRuntimeHostChatNamingPushState(
  state: RemoteRuntimeHostChatNamingPushState
): PersistedRemoteRuntimeHostChatNamingPushState {
  const persisted: PersistedRemoteRuntimeHostChatNamingPushState = {}
  const ids = new Set([
    ...state.snapshots.keys(),
    ...state.divergentHosts,
    ...state.pendingIntents.keys(),
    ...state.uncertainHosts
  ])
  for (const environmentId of ids) {
    persisted[environmentId] = {
      ...(state.snapshots.has(environmentId)
        ? { snapshot: state.snapshots.get(environmentId) }
        : {}),
      ...(state.divergentHosts.has(environmentId) ? { divergent: true } : {}),
      ...(state.pendingIntents.has(environmentId)
        ? { pending: state.pendingIntents.get(environmentId) }
        : {}),
      ...(state.uncertainHosts.has(environmentId) ? { uncertain: true } : {})
    }
  }
  return persisted
}

const defaultState = createRemoteRuntimeHostChatNamingPushState()

export type RemoteRuntimeHostCapabilityVerdict = 'supported' | 'unsupported' | 'unknown'

export type RemoteRuntimeHostChatNamingPush = {
  environmentId: string
  hostSupports: (capability: string) => Promise<RemoteRuntimeHostCapabilityVerdict>
  /** The host's reported switch; undefined when the host does not report one. */
  readHostNaming: () => Promise<boolean | undefined>
  call: (method: string, params: unknown) => Promise<RuntimeRpcResponse<unknown>>
}

export type RemoteRuntimeHostChatNaming = { antigravityChatNaming: boolean }

function isDivergent(
  state: RemoteRuntimeHostChatNamingPushState,
  environmentId: string,
  hostValue: boolean
): boolean {
  const snapshot = state.snapshots.get(environmentId)
  return snapshot !== undefined ? hostValue !== snapshot : hostValue !== HOST_FALLBACK
}

function recordSnapshot(
  state: RemoteRuntimeHostChatNamingPushState,
  environmentId: string,
  value: boolean
): void {
  state.snapshots.set(environmentId, value)
  state.onChange?.()
}

function adoptDivergent(
  state: RemoteRuntimeHostChatNamingPushState,
  environmentId: string,
  hostValue: boolean
): void {
  state.divergentHosts.add(environmentId)
  recordSnapshot(state, environmentId, hostValue)
}

function recordPending(
  state: RemoteRuntimeHostChatNamingPushState,
  environmentId: string,
  target: boolean
): void {
  state.pendingIntents.set(environmentId, target)
  state.onChange?.()
}

function clearPending(state: RemoteRuntimeHostChatNamingPushState, environmentId: string): void {
  if (state.pendingIntents.delete(environmentId)) {
    state.onChange?.()
  }
}

function markUncertain(state: RemoteRuntimeHostChatNamingPushState, environmentId: string): void {
  state.uncertainHosts.add(environmentId)
  state.onChange?.()
}

function clearUncertain(state: RemoteRuntimeHostChatNamingPushState, environmentId: string): void {
  if (state.uncertainHosts.delete(environmentId)) {
    state.onChange?.()
  }
}

async function readKnownHostValue(push: RemoteRuntimeHostChatNamingPush): Promise<boolean> {
  const hostValue = await push.readHostNaming()
  if (hostValue === undefined) {
    // No explicit host value is proof of nothing; fail so the push retries visibly.
    throw new Error('The host did not report its antigravityChatNaming value.')
  }
  return hostValue
}

function createPushAttempt(
  push: RemoteRuntimeHostChatNamingPush,
  readNaming: () => RemoteRuntimeHostChatNaming,
  state: RemoteRuntimeHostChatNamingPushState
): () => Promise<void> {
  return async () => {
    if (state.isCurrent?.() === false) {
      return
    }
    // A host edited in its own Settings keeps its value; divergence is sticky, also across restarts.
    if (state.divergentHosts.has(push.environmentId)) {
      return
    }
    const verdict = await push.hostSupports(HOST_ANTIGRAVITY_CHAT_NAMING_SETTING_RUNTIME_CAPABILITY)
    if (verdict === 'unknown') {
      // Unknown capabilities are not proof of an old host; fail so the push retries.
      throw new Error('The host did not report its capabilities.')
    }
    if (verdict === 'unsupported') {
      // An older host refuses a key it doesn't know (settings.update is strict).
      return
    }
    const hostValue = await readKnownHostValue(push)
    const pending = state.pendingIntents.get(push.environmentId)
    if (pending !== undefined) {
      const agreed = state.snapshots.get(push.environmentId) ?? HOST_FALLBACK
      if (hostValue === agreed) {
        // The earlier push never landed, or the host returned to the agreed value: resume.
        clearPending(state, push.environmentId)
        clearUncertain(state, push.environmentId)
      } else if (hostValue === pending) {
        // Ambiguous: our uncertain update applied, or the host was edited to the same value.
        // The boolean setting offers no third value to tell them apart, so pause sync here.
        markUncertain(state, push.environmentId)
        return
      } else {
        adoptDivergent(state, push.environmentId, hostValue)
        clearPending(state, push.environmentId)
        clearUncertain(state, push.environmentId)
        return
      }
    }
    if (isDivergent(state, push.environmentId, hostValue)) {
      adoptDivergent(state, push.environmentId, hostValue)
      clearPending(state, push.environmentId)
      clearUncertain(state, push.environmentId)
      return
    }
    // settings.update has no conditional/revision write, so re-read right before sending and
    // read back after. That narrows the race but cannot close it: a host edit landing between
    // the final re-read and the host applying this update is already overwritten by then, and
    // only later mismatches are detected. No atomicity is claimed for that narrow window.
    const recheck = await readKnownHostValue(push)
    if (recheck !== hostValue) {
      if (isDivergent(state, push.environmentId, recheck)) {
        adoptDivergent(state, push.environmentId, recheck)
      } else {
        recordSnapshot(state, push.environmentId, recheck)
      }
      clearPending(state, push.environmentId)
      clearUncertain(state, push.environmentId)
      return
    }
    const antigravityChatNaming = readNaming().antigravityChatNaming
    recordPending(state, push.environmentId, antigravityChatNaming)
    // The intent must be durable before the host can apply the update; a failed save aborts
    // the push here, before any RPC, so a crash cannot lose track of an applied update.
    await state.persist?.()
    if (state.isCurrent?.() === false) {
      return
    }
    let response: RuntimeRpcResponse<unknown>
    try {
      response = await push.call('settings.update', { antigravityChatNaming })
    } catch (error) {
      // Uncertain outcome: keep the intent and pause until the host returns to the agreed value.
      markUncertain(state, push.environmentId)
      throw error
    }
    if (!response.ok) {
      markUncertain(state, push.environmentId)
      throw new Error(response.error.message)
    }
    recordSnapshot(state, push.environmentId, antigravityChatNaming)
    // The confirmed snapshot must be durable before this push counts as synced; a failed
    // flush keeps the intent uncertain instead of silently scheduling the save.
    try {
      await state.persist?.()
    } catch (error) {
      markUncertain(state, push.environmentId)
      throw error
    }
    clearPending(state, push.environmentId)
    clearUncertain(state, push.environmentId)
    const after = await push.readHostNaming().catch(() => undefined)
    if (after !== undefined && after !== antigravityChatNaming) {
      console.warn(
        `[remote-hosts] ${push.environmentId} changed its chat naming switch during a push; leaving the host value in place.`
      )
      adoptDivergent(state, push.environmentId, after)
    }
  }
}

/** Reads the switch when sent, so quick toggles end on the latest value. */
export function pushRemoteRuntimeHostChatNaming(
  push: RemoteRuntimeHostChatNamingPush,
  readNaming: () => RemoteRuntimeHostChatNaming,
  retryDelaysMs: readonly number[] = WSL_HOST_PUSH_RETRY_DELAYS_MS,
  state: RemoteRuntimeHostChatNamingPushState = defaultState
): Promise<void> {
  return pushToWslOrcadHostWithRetry(
    queue,
    push.environmentId,
    createPushAttempt(push, readNaming, state),
    (error) => {
      console.warn(`[remote-hosts] Could not copy chat naming to ${push.environmentId}:`, error)
    },
    retryDelaysMs
  )
}

/**
 * Explicit user resync for a host paused by an uncertain push. Re-reads the host first:
 * a host back at the agreed value clears the pause and pushes normally; a host still at the
 * pending target is accepted as agreed (the host value is kept, never overwritten); any other
 * host value is a divergent per-host edit and is adopted sticky. Nothing here confirms a
 * timed-out push by value equality alone — only this deliberate action settles the ambiguity.
 */
export function reconcileRemoteRuntimeHostChatNamingPush(
  push: RemoteRuntimeHostChatNamingPush,
  readNaming: () => RemoteRuntimeHostChatNaming,
  state: RemoteRuntimeHostChatNamingPushState = defaultState
): Promise<void> {
  const { environmentId } = push
  // Same per-host queue as pushes, so a resync never races an in-flight update to this host.
  return runKeyedSerializedOperation(queue.pending, environmentId, async () => {
    if (state.divergentHosts.has(environmentId)) {
      return
    }
    const pending = state.pendingIntents.get(environmentId)
    const uncertain = state.uncertainHosts.has(environmentId)
    if (pending === undefined && !uncertain) {
      return createPushAttempt(push, readNaming, state)()
    }
    const verdict = await push.hostSupports(HOST_ANTIGRAVITY_CHAT_NAMING_SETTING_RUNTIME_CAPABILITY)
    if (verdict === 'unknown') {
      throw new Error('The host did not report its capabilities.')
    }
    if (verdict === 'unsupported') {
      return
    }
    const hostValue = await readKnownHostValue(push)
    const agreed = state.snapshots.get(environmentId) ?? HOST_FALLBACK
    if (hostValue === agreed) {
      clearPending(state, environmentId)
      clearUncertain(state, environmentId)
      await state.persist?.()
      return createPushAttempt(push, readNaming, state)()
    }
    if (pending !== undefined && hostValue === pending) {
      recordSnapshot(state, environmentId, hostValue)
      clearPending(state, environmentId)
      clearUncertain(state, environmentId)
      await state.persist?.()
      return
    }
    adoptDivergent(state, environmentId, hostValue)
    clearPending(state, environmentId)
    clearUncertain(state, environmentId)
    await state.persist?.()
  })
}
