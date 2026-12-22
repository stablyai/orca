import { isRuntimePairingHttpsOnlyEnabled } from '../../../shared/remote-runtime/pairing/browser-link-https-policy'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'

// Preserve the effective value on malformed writes so a bad update cannot disable HTTPS-only.
export function applyRuntimePairingHttpsOnlyUpdate(
  current: GlobalSettings,
  requested: Partial<GlobalSettings>,
  updates: Partial<GlobalSettings>
): void {
  if (!('runtimePairingHttpsOnly' in requested)) {
    return
  }
  updates.runtimePairingHttpsOnly =
    typeof requested.runtimePairingHttpsOnly === 'boolean'
      ? requested.runtimePairingHttpsOnly
      : isRuntimePairingHttpsOnlyEnabled(current.runtimePairingHttpsOnly)
}
