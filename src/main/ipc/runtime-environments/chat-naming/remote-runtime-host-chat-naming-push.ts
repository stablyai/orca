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
      const hostValue = await push.readHostNaming()
      const snapshot = snapshots.get(push.environmentId)
      // A per-host edit (Settings on that host) wins over this desktop until they agree again.
      const diverged =
        hostValue !== undefined &&
        (snapshot !== undefined ? hostValue !== snapshot : hostValue !== HOST_FALLBACK)
      if (diverged) {
        snapshots.set(push.environmentId, hostValue)
        return
      }
      const antigravityChatNaming = readNaming().antigravityChatNaming
      const response = await push.call('settings.update', { antigravityChatNaming })
      if (!response.ok) {
        throw new Error(response.error.message)
      }
      snapshots.set(push.environmentId, antigravityChatNaming)
    },
    (error) => {
      console.warn(`[remote-hosts] Could not copy chat naming to ${push.environmentId}:`, error)
    },
    retryDelaysMs
  )
}
