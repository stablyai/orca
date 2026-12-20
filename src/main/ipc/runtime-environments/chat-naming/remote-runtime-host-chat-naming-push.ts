/** Chat naming runs on the host, so a paired remote host follows this desktop's Antigravity naming switch. */
import { HOST_ANTIGRAVITY_CHAT_NAMING_SETTING_RUNTIME_CAPABILITY } from '../../../../shared/remote-runtime/protocol/orcad-runtime-capabilities'
import type { RuntimeRpcResponse } from '../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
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

/** Per-host last agreed value, divergence flag, and unresolved push intent; persisted so restarts keep all three. */
export type RemoteRuntimeHostChatNamingPushState = {
  snapshots: Map<string, boolean>
  divergentHosts: Set<string>
  pendingIntents: Map<string, boolean>
  onChange?: () => void
}

export function createRemoteRuntimeHostChatNamingPushState(
  persisted: PersistedRemoteRuntimeHostChatNamingPushState = {},
  onChange?: () => void
): RemoteRuntimeHostChatNamingPushState {
  const snapshots = new Map<string, boolean>()
  const divergentHosts = new Set<string>()
  const pendingIntents = new Map<string, boolean>()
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
  }
  return { snapshots, divergentHosts, pendingIntents, onChange }
}

export function serializeRemoteRuntimeHostChatNamingPushState(
  state: RemoteRuntimeHostChatNamingPushState
): PersistedRemoteRuntimeHostChatNamingPushState {
  const persisted: PersistedRemoteRuntimeHostChatNamingPushState = {}
  const ids = new Set([
    ...state.snapshots.keys(),
    ...state.divergentHosts,
    ...state.pendingIntents.keys()
  ])
  for (const environmentId of ids) {
    persisted[environmentId] = {
      ...(state.snapshots.has(environmentId)
        ? { snapshot: state.snapshots.get(environmentId) }
        : {}),
      ...(state.divergentHosts.has(environmentId) ? { divergent: true } : {}),
      ...(state.pendingIntents.has(environmentId)
        ? { pending: state.pendingIntents.get(environmentId) }
        : {})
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

async function readKnownHostValue(push: RemoteRuntimeHostChatNamingPush): Promise<boolean> {
  const hostValue = await push.readHostNaming()
  if (hostValue === undefined) {
    // No explicit host value is proof of nothing; fail so the push retries visibly.
    throw new Error('The host did not report its antigravityChatNaming value.')
  }
  return hostValue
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
    async () => {
      // A host edited in its own Settings keeps its value; divergence is sticky, also across restarts.
      if (state.divergentHosts.has(push.environmentId)) {
        return
      }
      const verdict = await push.hostSupports(
        HOST_ANTIGRAVITY_CHAT_NAMING_SETTING_RUNTIME_CAPABILITY
      )
      if (verdict === 'unknown') {
        // Unknown capabilities are not proof of an old host; fail so the push retries.
        throw new Error('The host did not report its capabilities.')
      }
      if (verdict === 'unsupported') {
        // An older host refuses a key it doesn't know (settings.update is strict).
        return
      }
      const hostValue = await readKnownHostValue(push)
      // An earlier update may have been applied by the host after its response was lost.
      const pending = state.pendingIntents.get(push.environmentId)
      if (pending !== undefined && hostValue === pending) {
        recordSnapshot(state, push.environmentId, pending)
        clearPending(state, push.environmentId)
      }
      if (isDivergent(state, push.environmentId, hostValue)) {
        adoptDivergent(state, push.environmentId, hostValue)
        clearPending(state, push.environmentId)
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
        return
      }
      const antigravityChatNaming = readNaming().antigravityChatNaming
      recordPending(state, push.environmentId, antigravityChatNaming)
      const response = await push.call('settings.update', { antigravityChatNaming })
      if (!response.ok) {
        // Keep the pending intent: the host may still have applied the update.
        throw new Error(response.error.message)
      }
      recordSnapshot(state, push.environmentId, antigravityChatNaming)
      clearPending(state, push.environmentId)
      const after = await push.readHostNaming().catch(() => undefined)
      if (after !== undefined && after !== antigravityChatNaming) {
        console.warn(
          `[remote-hosts] ${push.environmentId} changed its chat naming switch during a push; leaving the host value in place.`
        )
        adoptDivergent(state, push.environmentId, after)
      }
    },
    (error) => {
      console.warn(`[remote-hosts] Could not copy chat naming to ${push.environmentId}:`, error)
    },
    retryDelaysMs
  )
}
