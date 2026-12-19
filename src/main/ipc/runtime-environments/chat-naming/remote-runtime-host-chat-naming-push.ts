/** Chat naming runs on the host, so a paired remote host follows this desktop's Antigravity naming switch. */
import { HOST_ANTIGRAVITY_CHAT_NAMING_SETTING_RUNTIME_CAPABILITY } from '../../../../shared/remote-runtime/protocol/orcad-runtime-capabilities'
import type { RuntimeRpcResponse } from '../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { resolveHostOwnedSetting } from '../../../../shared/settings/host-owned-settings'
import {
  createWslOrcadHostPushQueue,
  pushToWslOrcadHostWithRetry,
  WSL_HOST_PUSH_RETRY_DELAYS_MS
} from '../../../wsl/orcad/wsl-orcad-host-push-retry'

const queue = createWslOrcadHostPushQueue()

/** The last value each host is known to agree on: pushed by this desktop, or adopted after a per-host edit. */
const snapshots = new Map<string, boolean>()

/** Hosts edited in their own Settings this session: their value wins, so this desktop never pushes to them again. */
const divergentHosts = new Set<string>()

const HOST_FALLBACK = resolveHostOwnedSetting({}, 'antigravityChatNaming')

export type RemoteRuntimeHostCapabilityVerdict = 'supported' | 'unsupported' | 'unknown'

export type RemoteRuntimeHostChatNamingPush = {
  environmentId: string
  hostSupports: (capability: string) => Promise<RemoteRuntimeHostCapabilityVerdict>
  /** The host's reported switch; undefined when the host does not report one. */
  readHostNaming: () => Promise<boolean | undefined>
  call: (method: string, params: unknown) => Promise<RuntimeRpcResponse<unknown>>
}

export type RemoteRuntimeHostChatNaming = { antigravityChatNaming: boolean }

function isDivergent(environmentId: string, hostValue: boolean): boolean {
  const snapshot = snapshots.get(environmentId)
  return snapshot !== undefined ? hostValue !== snapshot : hostValue !== HOST_FALLBACK
}

function adoptDivergent(environmentId: string, hostValue: boolean): void {
  divergentHosts.add(environmentId)
  snapshots.set(environmentId, hostValue)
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
  retryDelaysMs: readonly number[] = WSL_HOST_PUSH_RETRY_DELAYS_MS
): Promise<void> {
  return pushToWslOrcadHostWithRetry(
    queue,
    push.environmentId,
    async () => {
      // A host edited in its own Settings keeps its value for the rest of this session.
      if (divergentHosts.has(push.environmentId)) {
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
      if (isDivergent(push.environmentId, hostValue)) {
        adoptDivergent(push.environmentId, hostValue)
        return
      }
      // settings.update has no conditional write, so re-read right before sending.
      const recheck = await readKnownHostValue(push)
      if (recheck !== hostValue) {
        if (isDivergent(push.environmentId, recheck)) {
          adoptDivergent(push.environmentId, recheck)
        } else {
          snapshots.set(push.environmentId, recheck)
        }
        return
      }
      const antigravityChatNaming = readNaming().antigravityChatNaming
      const response = await push.call('settings.update', { antigravityChatNaming })
      if (!response.ok) {
        throw new Error(response.error.message)
      }
      snapshots.set(push.environmentId, antigravityChatNaming)
      const after = await push.readHostNaming().catch(() => undefined)
      if (after !== undefined && after !== antigravityChatNaming) {
        console.warn(
          `[remote-hosts] ${push.environmentId} changed its chat naming switch during a push; leaving the host value in place.`
        )
        adoptDivergent(push.environmentId, after)
      }
    },
    (error) => {
      console.warn(`[remote-hosts] Could not copy chat naming to ${push.environmentId}:`, error)
    },
    retryDelaysMs
  )
}
