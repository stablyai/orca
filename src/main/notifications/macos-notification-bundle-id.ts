import { runtimeAppIdentity } from '../app-profiles/app-profile'

// Dev launches run a rebranded Electron.app whose bundle ID the launcher exports.
export function getMacosNotificationBundleId(): string {
  return process.env.ORCA_DEV_MACOS_BUNDLE_ID ?? runtimeAppIdentity().appId
}
