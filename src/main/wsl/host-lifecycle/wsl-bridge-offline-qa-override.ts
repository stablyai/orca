// Kept out of wsl-bridge-offline.ts: worker graphs reach that check through Git command
// resolution, and the release-policy reader this needs would pull fetch and file-write code in.
import { releaseAssetPolicyChannelForAppVersion } from '../../remote-policies/release-asset-policy-live-update'

export const WSL_BRIDGE_OFFLINE_QA_ENV = 'ORCA_QA_WSL_BRIDGE_OFFLINE'

/** `on` or `off` on a prerelease build; null when unset, unreadable, or not allowed on this build. */
export function wslBridgeOfflineQaOverride(
  env: Readonly<Record<string, string | undefined>>,
  appVersion: string
): boolean | null {
  const value = env[WSL_BRIDGE_OFFLINE_QA_ENV]?.trim().toLowerCase()
  if (!value || releaseAssetPolicyChannelForAppVersion(appVersion) !== 'next') {
    return null
  }
  return value === 'on' ? true : value === 'off' ? false : null
}
