import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  WINDOWS_REGISTRY_CONTRACT_VERSION,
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
      /Stale/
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
