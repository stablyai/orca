import { createRequire } from 'node:module'
import { describe, expect, it, vi } from 'vitest'
import { join, resolve } from 'node:path'
import {
  trustedWindowsRegistryPackagePath,
  WINDOWS_REGISTRY_CONTRACT_VERSION,
  windowsRegistryAppRoots,
  wrapStagedWindowsRegistry
} from './windows-native-registry'

const packageWrapper: { REQUIRED_CONTRACT_VERSION: number; HK: { CU: number; LM: number } } =
  createRequire(import.meta.url)(
    resolve(import.meta.dirname, '../../../native/windows-registry/index.js')
  )

describe("orcad's staged registry binding", () => {
  it('reads keys as the package wrapper does, by value name', () => {
    const getKey = vi.fn(() => [{ name: 'Path', type: 1, value: 'C:\\bin' }])
    const registry = wrapStagedWindowsRegistry({
      contractVersion: WINDOWS_REGISTRY_CONTRACT_VERSION,
      getKey
    })
    expect(registry.getRegistryKey(registry.HK.CU, 'Environment')?.Path?.value).toBe('C:\\bin')
    expect(getKey).toHaveBeenCalledWith(packageWrapper.HK.CU, 'Environment')
  })

  it('refuses a stale binding, which reads an unreadable key as absent', () => {
    expect(() => wrapStagedWindowsRegistry({ contractVersion: 1, getKey: () => null })).toThrow(
      expect.objectContaining({ code: 'ERR_ORCA_STALE_NATIVE_ADDON' })
    )
  })

  it("keeps the package's contract version and hive handles", () => {
    expect(WINDOWS_REGISTRY_CONTRACT_VERSION).toBe(packageWrapper.REQUIRED_CONTRACT_VERSION)
    const registry = wrapStagedWindowsRegistry({
      contractVersion: WINDOWS_REGISTRY_CONTRACT_VERSION,
      getKey: () => null
    })
    expect(registry.HK).toEqual({ CU: packageWrapper.HK.CU, LM: packageWrapper.HK.LM })
  })
})

describe("the desktop app's registry package", () => {
  // Launched through a junction: resourcesPath is the link, the resolver returns the real path.
  const real = join('/', 'real', 'Orca', 'resources')
  const roots = windowsRegistryAppRoots(
    join(real, 'app.asar', 'out', 'main', 'chunks'),
    join('/', 'link', 'Orca', 'resources')
  )

  it('loads from the real resources dir when the app was launched through a link', () => {
    const resolved = join(real, 'app.asar.unpacked', 'node_modules', '@orca', 'windows-registry')
    expect(trustedWindowsRegistryPackagePath(join(resolved, 'index.js'), roots)).toBe(
      join(resolved, 'index.js')
    )
  })

  it('still refuses a package planted outside the app', () => {
    const planted = join('/', 'node_modules', '@orca', 'windows-registry', 'index.js')
    expect(() => trustedWindowsRegistryPackagePath(planted, roots)).toThrow(/outside the app/)
  })
})
