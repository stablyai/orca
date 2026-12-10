/** Chat naming runs on the host, so a WSL host follows this desktop's chat naming switches. */
import {
  HOST_ANTIGRAVITY_CHAT_NAMING_SETTING_RUNTIME_CAPABILITY,
  HOST_CHAT_AUTO_NAME_SETTING_RUNTIME_CAPABILITY,
  HOST_PRIVACY_MODE_SETTING_RUNTIME_CAPABILITY
} from '../../../shared/remote-runtime/protocol/orcad-runtime-capabilities'
import type { WslOrcadHostAccountPush } from './wsl-orcad-host-account-push'
import {
  createWslOrcadHostPushQueue,
  pushToWslOrcadHostWithRetry,
  WSL_HOST_PUSH_RETRY_DELAYS_MS
} from './wsl-orcad-host-push-retry'

const queue = createWslOrcadHostPushQueue()
const provisioningQueue = createWslOrcadHostPushQueue()

export type WslHostChatNaming = {
  nativeChatAutoName: boolean
  antigravityChatNaming: boolean
  privacyModeEnabled?: boolean
}

/** Reads the switches when sent, so quick toggles end on the latest values. */
export function pushWslOrcadHostChatAutoName(
  push: Pick<WslOrcadHostAccountPush, 'environmentId' | 'hostSupports' | 'call'>,
  readNaming: () => WslHostChatNaming,
  retryDelaysMs: readonly number[] = WSL_HOST_PUSH_RETRY_DELAYS_MS,
  provisionPrivacy = false
): Promise<void> {
  return pushToWslOrcadHostWithRetry(
    provisionPrivacy ? provisioningQueue : queue,
    push.environmentId,
    async () => {
      // One after the other, so the second reads the status the first cached.
      const capabilities = provisionPrivacy
        ? [HOST_PRIVACY_MODE_SETTING_RUNTIME_CAPABILITY]
        : [
            HOST_CHAT_AUTO_NAME_SETTING_RUNTIME_CAPABILITY,
            HOST_ANTIGRAVITY_CHAT_NAMING_SETTING_RUNTIME_CAPABILITY
          ]
      const verdicts: Awaited<ReturnType<typeof push.hostSupports>>[] = []
      for (const capability of capabilities) {
        verdicts.push(await push.hostSupports(capability))
      }
      if (verdicts.includes('unknown')) {
        // Unknown capabilities are not proof of an old host; fail so the push retries.
        throw new Error('The host did not report its capabilities.')
      }
      const [first, second] = verdicts.map((verdict) => verdict === 'supported')
      const naming = readNaming()
      // An older host refuses a key it doesn't know (settings.update is strict).
      const updates = provisionPrivacy
        ? first
          ? { privacyModeEnabled: naming.privacyModeEnabled }
          : {}
        : {
            ...(first ? { nativeChatAutoName: naming.nativeChatAutoName } : {}),
            ...(second ? { antigravityChatNaming: naming.antigravityChatNaming } : {})
          }
      if (Object.keys(updates).length === 0) {
        return
      }
      const response = await push.call('settings.update', updates)
      if (!response.ok) {
        throw new Error(response.error.message)
      }
    },
    (error) => {
      console.warn(`[wsl-hosts] Could not copy chat naming to ${push.environmentId}:`, error)
    },
    retryDelaysMs
  )
}
