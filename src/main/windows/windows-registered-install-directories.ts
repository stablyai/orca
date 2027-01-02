import { win32 } from 'node:path'
import { isLocalWindowsDrivePath } from '#shared/shell/command-resolution/windows-codex-msix-parsing'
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

/** The folder of the program an Uninstall entry's `DisplayIcon` names, such as `"<exe>",0`. */
function installDirectoryFromDisplayIcon(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null
  }
  let raw = value.trim()
  if (raw.startsWith('"')) {
    const end = raw.indexOf('"', 1)
    if (end === -1) {
      return null
    }
    raw = raw.slice(1, end)
  }
  raw = raw.replace(/,\s*-?\d+$/, '').trim()
  if (!/\.exe$/i.test(raw) || !isLocalWindowsDrivePath(raw) || /[;\0\r\n"]/.test(raw)) {
    return null
  }
  const dir = win32.dirname(raw)
  return isLocalWindowsDrivePath(dir) && dir !== raw ? dir : null
}

/** The folders registered under any of `keys`; some installers record only the program's icon. */
export function windowsInstallDirectoriesFromRegistry(
  keys: readonly string[],
  options?: { fallbackToDisplayIcon?: boolean }
): string[] {
  try {
    const registry = loadWindowsNativeRegistry()
    return keys.flatMap((key) =>
      [registry.HK.CU, registry.HK.LM].flatMap((root) => {
        try {
          const entry = registry.getRegistryKey(root, key)
          const value = entry?.InstallLocation?.value
          const location = typeof value === 'string' ? value.trim() : ''
          if (location) {
            return [location]
          }
          const fromIcon = options?.fallbackToDisplayIcon
            ? installDirectoryFromDisplayIcon(entry?.DisplayIcon?.value)
            : null
          return fromIcon ? [fromIcon] : []
        } catch {
          return []
        }
      })
    )
  } catch {
    return []
  }
}
