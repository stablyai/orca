import { describe, expect, it } from 'vitest'
import {
  loadWindowsNativeRegistry,
  type WindowsNativeRegistryModule
} from './windows-native-registry'

// Pins the real addon's error contract, which the managed-policy fail-closed boundary relies
// on: null is reserved for an absent key, every other failure throws. Runs only on Windows
// hosts where the vendored addon is built.
function loadBuiltRegistry(): WindowsNativeRegistryModule | null {
  if (process.platform !== 'win32') {
    return null
  }
  try {
    const registry = loadWindowsNativeRegistry()
    registry.getRegistryKey(registry.HK.LM, 'SOFTWARE')
    return registry
  } catch {
    return null
  }
}

const registry = loadBuiltRegistry()

describe('windows native registry addon error contract', () => {
  it.runIf(registry !== null)('returns null only for an absent key', () => {
    expect(
      registry!.getRegistryKey(registry!.HK.LM, 'SOFTWARE\\OrcaAbsentKeyForContractTest\\Nope')
    ).toBeNull()
  })

  it.runIf(registry !== null)(
    'throws instead of returning null when a key exists but cannot be read',
    () => {
      // HKLM\SECURITY exists on every Windows install and is readable only by SYSTEM, so a
      // user-mode open fails with ERROR_ACCESS_DENIED rather than ERROR_FILE_NOT_FOUND.
      expect(() => registry!.getRegistryKey(registry!.HK.LM, 'SECURITY')).toThrow(
        /RegOpenKeyExW failed/
      )
    }
  )
})
