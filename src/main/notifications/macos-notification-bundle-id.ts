import { getMacBundleIdentifier } from '../macos-bundle-identifier'

const MACOS_PACKAGED_BUNDLE_ID = 'com.stablyai.orca'

// Dev launches run a rebranded Electron.app whose bundle ID the launcher exports.
// Why the running bundle next: a renamed build must address its own identity, not the default app's.
export function getMacosNotificationBundleId(): string {
  return process.env.ORCA_DEV_MACOS_BUNDLE_ID ?? getMacBundleIdentifier() ?? MACOS_PACKAGED_BUNDLE_ID
}
