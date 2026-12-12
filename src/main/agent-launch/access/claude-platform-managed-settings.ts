import { MAX_AGENT_STATE_FILE_BYTES } from '../../codex/configuration/agent-state-file-reader'
import { macosManagedPreferences } from './macos-managed-preferences'
import {
  loadWindowsNativeRegistry,
  WINDOWS_REG_EXPAND_SZ,
  WINDOWS_REG_SZ
} from '../../windows/windows-native-registry'

function windowsSettings(): unknown[] | null {
  const registry = loadWindowsNativeRegistry()
  const settings: unknown[] = []
  for (const hive of [registry.HK.LM, registry.HK.CU]) {
    const values = registry.getRegistryKey(hive, 'SOFTWARE\\Policies\\ClaudeCode')
    // The native registry contract distinguishes a missing key from a failed read.
    if (values === null) {
      continue
    }
    if (!values) {
      return null
    }
    for (const [name, entry] of Object.entries(values)) {
      if (name.toLowerCase() !== 'settings') {
        continue
      }
      if (
        !entry ||
        (entry.type !== WINDOWS_REG_SZ && entry.type !== WINDOWS_REG_EXPAND_SZ) ||
        typeof entry.value !== 'string' ||
        Buffer.byteLength(entry.value) > MAX_AGENT_STATE_FILE_BYTES ||
        (entry.type === WINDOWS_REG_EXPAND_SZ && /%[^%]+%/.test(entry.value))
      ) {
        return null
      }
      settings.push(JSON.parse(entry.value))
    }
  }
  return settings
}

/** A local policy can supersede or contribute to JSON even with --setting-sources disabled.
 * Check each candidate conservatively instead of inferring the CLI's policy precedence mode. */
export async function claudePlatformManagedSettings(): Promise<unknown[] | null> {
  try {
    if (process.platform === 'win32') {
      return windowsSettings()
    }
    if (process.platform === 'darwin') {
      return await macosManagedPreferences('com.anthropic.claudecode')
    }
    return []
  } catch {
    return null
  }
}
