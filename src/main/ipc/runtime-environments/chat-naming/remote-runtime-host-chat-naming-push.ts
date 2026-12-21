/** Chat naming runs on the host, so a paired remote host follows this desktop's Antigravity naming switch. */
import { HOST_ANTIGRAVITY_CHAT_NAMING_SETTING_RUNTIME_CAPABILITY } from '../../../../shared/remote-runtime/protocol/orcad-runtime-capabilities'
import type { RuntimeRpcResponse } from '../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { runKeyedSerializedOperation } from '../../../../shared/concurrency/keyed-serialized-operations'
import { resolveHostOwnedSetting } from '../../../../shared/settings/host-owned-settings'
import {
  createWslOrcadHostPushQueue,
  pushToWslOrcadHostWithRetry,
  WSL_HOST_PUSH_RETRY_DELAYS_MS
} from '../../../wsl/orcad/wsl-orcad-host-push-retry'
import {
  bindPushStateToPairing,
  captureHostState,
  createRemoteRuntimeHostChatNamingPushState,
  hostStateMatches,
  restoreHostState,
  settleHostState,
  type RemoteRuntimeHostChatNamingPushState
} from './remote-runtime-host-chat-naming-journal'

export {
  createRemoteRuntimeHostChatNamingPushState,
  serializeRemoteRuntimeHostChatNamingPushState
} from './remote-runtime-host-chat-naming-journal'
export type {
  PersistedRemoteRuntimeHostChatNamingPushState,
  RemoteRuntimeHostChatNamingPushState
} from './remote-runtime-host-chat-naming-journal'

const queue = createWslOrcadHostPushQueue()

const HOST_FALLBACK = resolveHostOwnedSetting({}, 'antigravityChatNaming')

const defaultState = createRemoteRuntimeHostChatNamingPushState()

export type RemoteRuntimeHostCapabilityVerdict = 'supported' | 'unsupported' | 'unknown'

export type RemoteRuntimeHostChatNamingPush = {
  environmentId: string
  /** Pairing this attempt is bound to; the wiring fences every RPC to it and the journal is reset when it changes. */
  pairingRevision?: number
  isReadyPairing?: () => Promise<boolean>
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

function clearUnsent(state: RemoteRuntimeHostChatNamingPushState, environmentId: string): void {
  if (state.unsentHosts.delete(environmentId)) {
    state.onChange?.()
  }
}

/**
 * Returns true when the host value is the one before our last flipping settlement: the host
 * may have rolled back an acknowledged but unsaved update, which no read can tell from an edit.
 * Checking previousSnapshot before deleting it, then pausing keeps Resync available for that case.
 */
function adoptDivergent(
  state: RemoteRuntimeHostChatNamingPushState,
  environmentId: string,
  hostValue: boolean
): boolean {
  const rollbackSuspect = state.previousSnapshots.get(environmentId) === hostValue
  state.previousSnapshots.delete(environmentId)
  state.divergentHosts.add(environmentId)
  recordSnapshot(state, environmentId, hostValue)
  clearUnsent(state, environmentId)
  if (rollbackSuspect) {
    markUncertain(state, environmentId)
  }
  return rollbackSuspect
}

function recordPending(
  state: RemoteRuntimeHostChatNamingPushState,
  environmentId: string,
  target: boolean
): void {
  state.pendingIntents.set(environmentId, target)
  state.unsentHosts.delete(environmentId)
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

function clearPendingAfterDivergence(
  state: RemoteRuntimeHostChatNamingPushState,
  environmentId: string,
  rollbackSuspect: boolean
): void {
  clearPending(state, environmentId)
  if (!rollbackSuspect) {
    clearUncertain(state, environmentId)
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
  state: RemoteRuntimeHostChatNamingPushState,
  resuming = false
): (isLatest?: () => boolean) => Promise<void> {
  return async (isLatest) => {
    if (state.isCurrent?.() === false || isLatest?.() === false) {
      return
    }
    if (push.isReadyPairing && !(await push.isReadyPairing())) {
      if (resuming) {
        throw new Error('The remote host disconnected during resync.')
      }
      return
    }
    bindPushStateToPairing(state, push.environmentId, push.pairingRevision)
    if (
      !resuming &&
      state.uncertainHosts.has(push.environmentId) &&
      !state.pendingIntents.has(push.environmentId)
    ) {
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
    const agreed = state.snapshots.get(push.environmentId) ?? HOST_FALLBACK
    // Keep the original pause for rollback until the replacement intent is durable.
    if (pending !== undefined && hostValue !== agreed) {
      if (hostValue === pending) {
        // Ambiguous: our uncertain update applied, or the host was edited to the same value.
        // The boolean setting offers no third value to tell them apart, so pause sync here.
        markUncertain(state, push.environmentId)
        return
      }
      const rollbackSuspect = adoptDivergent(state, push.environmentId, hostValue)
      clearPendingAfterDivergence(state, push.environmentId, rollbackSuspect)
      return
    }
    if (isDivergent(state, push.environmentId, hostValue)) {
      const rollbackSuspect = adoptDivergent(state, push.environmentId, hostValue)
      clearPendingAfterDivergence(state, push.environmentId, rollbackSuspect)
      return
    }
    // settings.update has no conditional/revision write, so re-read right before sending and
    // read back after. That narrows the race but cannot close it: a host edit landing between
    // the final re-read and the host applying this update is already overwritten by then, and
    // only later mismatches are detected. No atomicity is claimed for that narrow window.
    const recheck = await readKnownHostValue(push)
    if (recheck !== hostValue) {
      let rollbackSuspect = false
      if (isDivergent(state, push.environmentId, recheck)) {
        rollbackSuspect = adoptDivergent(state, push.environmentId, recheck)
      } else {
        recordSnapshot(state, push.environmentId, recheck)
        clearUnsent(state, push.environmentId)
      }
      clearPendingAfterDivergence(state, push.environmentId, rollbackSuspect)
      return
    }
    const antigravityChatNaming = readNaming().antigravityChatNaming
    const beforePending = captureHostState(state, push.environmentId)
    recordPending(state, push.environmentId, antigravityChatNaming)
    const stagedPending = captureHostState(state, push.environmentId)
    // The intent must be durable before the host can apply the update; a failed save aborts
    // the push here, before any RPC, so a crash cannot lose track of an applied update.
    // No update was sent, so this attempt's intent is dropped again - but only while the
    // entry still matches this attempt exactly, so a concurrent newer write is never rewound.
    // (If the save landed despite the error, the durable record still holds the intent and a
    // restart re-promotes it to uncertain: fail-safe pause, never a silent settle.)
    try {
      await state.persist?.()
    } catch (error) {
      if (
        state.isCurrent?.() !== false &&
        hostStateMatches(state, push.environmentId, stagedPending)
      ) {
        restoreHostState(state, push.environmentId, beforePending)
        // Nothing reached the host; surface a retry unless the restored row already pauses sync.
        if (!beforePending.uncertain && beforePending.pending === undefined) {
          state.unsentHosts.add(push.environmentId)
          state.onChange?.()
        }
      }
      throw error
    }
    if (state.isCurrent?.() === false) {
      return
    }
    if (isLatest?.() === false) {
      if (hostStateMatches(state, push.environmentId, stagedPending)) {
        restoreHostState(state, push.environmentId, beforePending)
        await state.persist?.()
      }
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
    const beforeSettlement = captureHostState(state, push.environmentId)
    try {
      await settleHostState(state, push.environmentId, antigravityChatNaming, false, false, agreed)
    } catch (error) {
      if (
        state.isCurrent?.() !== false &&
        hostStateMatches(state, push.environmentId, beforeSettlement)
      ) {
        markUncertain(state, push.environmentId)
      }
      throw error
    }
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
 * A divergent host paused as a possible rollback of an acknowledged update settles here too:
 * it is accepted as settled, never overwritten by the resumed push.
 */
export function reconcileRemoteRuntimeHostChatNamingPush(
  push: RemoteRuntimeHostChatNamingPush,
  readNaming: () => RemoteRuntimeHostChatNaming,
  state: RemoteRuntimeHostChatNamingPushState = defaultState
): Promise<void> {
  const { environmentId } = push
  // Same per-host queue as pushes, so a resync never races an in-flight update to this host.
  return runKeyedSerializedOperation(queue.pending, environmentId, async () => {
    if (state.isCurrent?.() === false || (push.isReadyPairing && !(await push.isReadyPairing()))) {
      throw new Error('Select a connected remote host to resync chat naming.')
    }
    bindPushStateToPairing(state, environmentId, push.pairingRevision)
    const pending = state.pendingIntents.get(environmentId)
    const uncertain = state.uncertainHosts.has(environmentId)
    const divergent = state.divergentHosts.has(environmentId)
    const unsent = state.unsentHosts.has(environmentId)
    if (divergent && !uncertain && !unsent) {
      return
    }
    if (pending === undefined && !uncertain && !divergent) {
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
    await settleHostState(
      state,
      environmentId,
      hostValue === agreed ? state.snapshots.get(environmentId) : hostValue,
      divergent || (hostValue !== agreed && hostValue !== pending),
      hostValue === agreed && !divergent,
      agreed
    )
    if (hostValue === agreed && !divergent) {
      await createPushAttempt(push, readNaming, state, true)()
    }
  })
}
