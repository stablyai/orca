import {
  allowBackgroundUpdatesAndRules,
  type PrivacyPolicySettings
} from '../../../../../shared/privacy/privacy-policy'
import type { ManagedRuntimeInstallation } from '../../../../node-runtime/managed-runtime-installation'
import { onManagedAgentUse } from '../../../../managed-agent-cli/managed-agent-cli-registry'
import { onManagedServerUse } from '../../../../node-runtime/managed-runtime-release'

const AUTO_UPDATE_FIRST_CHECK_MS = 2 * 60_000
const AUTO_UPDATE_USE_THROTTLE_MS = 10 * 60_000
let autoUpdatesStarted = false
const lastUseCheck = new Map<string, number>()

/** Use is the signal a copy matters; the installation's own backoff decides whether it downloads. */
function checkForUpdateOnUse(
  key: string,
  settings: PrivacyPolicySettings,
  installations: ReadonlyMap<string, ManagedRuntimeInstallation>
): void {
  if (!allowBackgroundUpdatesAndRules(settings)) {
    return
  }
  const now = Date.now()
  if (now - (lastUseCheck.get(key) ?? 0) >= AUTO_UPDATE_USE_THROTTLE_MS) {
    lastUseCheck.set(key, now)
    checkForUpdate(installations, key)
  }
}

function checkForUpdate(
  installations: ReadonlyMap<string, ManagedRuntimeInstallation>,
  key: string
): void {
  installations
    .get(key)
    ?.updateIfBehind()
    .catch((error: unknown) => {
      console.warn(`[managed-runtime] ${key} update check failed:`, error)
    })
}

/** Keep Orca's own copies current without a client ever prompting: once after launch, then as they're used.
 *  Installs only add a release folder, so chats on the older one keep running it. */
export function scheduleManagedRuntimeAutoUpdates(
  installations: ReadonlyMap<string, ManagedRuntimeInstallation>,
  settings: () => PrivacyPolicySettings,
  subscribePrivacyChanges: (listener: () => void) => () => void
): void {
  if (autoUpdatesStarted) {
    return
  }
  autoUpdatesStarted = true
  // Wait out startup so the first check never competes with launching the app.
  setTimeout(() => {
    const sweep = (): boolean => {
      if (!allowBackgroundUpdatesAndRules(settings())) {
        return false
      }
      for (const key of installations.keys()) {
        checkForUpdate(installations, key)
      }
      return true
    }
    if (!sweep()) {
      const unsubscribe = subscribePrivacyChanges(() => {
        if (sweep()) {
          unsubscribe()
        }
      })
    }
    // A server's download is large, so a chat started during startup never begins it early.
    onManagedServerUse((agent) => checkForUpdateOnUse(`server:${agent}`, settings(), installations))
  }, AUTO_UPDATE_FIRST_CHECK_MS).unref()
  // The release lookup itself is cached for an hour.
  onManagedAgentUse((agent) => checkForUpdateOnUse(`cli:${agent}`, settings(), installations))
}
