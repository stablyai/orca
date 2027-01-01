import { loadWindowsNativeRegistry } from './windows-native-registry'

// electron-builder's APP_GUID: UUID v5 of the app id, the same for every channel.
const ORCA_INSTALL_KEY = 'Software\\2b325ec9-0ed1-575f-ad70-e08307aee879'

/** Folders the Windows installer registered, which a user can choose; empty when unreadable. */
export function windowsRegisteredInstallDirectories(installKey = ORCA_INSTALL_KEY): string[] {
  try {
    const registry = loadWindowsNativeRegistry()
    return [registry.HK.CU, registry.HK.LM].flatMap((root) => {
      try {
        const location = registry.getRegistryKey(root, installKey)?.InstallLocation?.value
        return typeof location === 'string' && location ? [location] : []
      } catch {
        return []
      }
    })
  } catch {
    return []
  }
}
