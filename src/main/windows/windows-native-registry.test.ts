import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import Module, { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { readWindowsManagedPolicy } from '../orca-profiles/managed-policy/managed-policy-reader'
import {
  loadWindowsNativeRegistry,
  type WindowsNativeRegistryModule
} from './windows-native-registry'

const repoRoot = resolve(import.meta.dirname, '../../..')
const nodeRequire = createRequire(import.meta.url)

type BuiltRegistryLoadResult =
  | { status: 'skip' }
  | { status: 'ready'; registry: WindowsNativeRegistryModule }
  | { status: 'error'; error: unknown }

function isMissingAddonBinary(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === 'MODULE_NOT_FOUND'
  )
}

function isWindowsNativeRegistryModule(value: unknown): value is WindowsNativeRegistryModule {
  return (
    typeof value === 'object' &&
    value !== null &&
    'getRegistryKey' in value &&
    typeof value.getRegistryKey === 'function' &&
    'HK' in value &&
    typeof value.HK === 'object' &&
    value.HK !== null
  )
}

// Pins the real addon's error contract, which the managed-policy fail-closed boundary relies
// on: null is reserved for an absent key, every other failure throws. Runs only on Windows
// hosts where the vendored addon is built; a stale addon fails loudly instead of skipping.
function loadBuiltRegistry(): BuiltRegistryLoadResult {
  if (process.platform !== 'win32') {
    return { status: 'skip' }
  }
  try {
    const registry = loadWindowsNativeRegistry()
    registry.getRegistryKey(registry.HK.LM, 'SOFTWARE')
    return { status: 'ready', registry }
  } catch (error) {
    if (isMissingAddonBinary(error)) {
      return { status: 'skip' }
    }
    return { status: 'error', error }
  }
}

const builtRegistry = loadBuiltRegistry()

function requireBuiltRegistry(): WindowsNativeRegistryModule {
  if (builtRegistry.status === 'error') {
    throw builtRegistry.error
  }
  if (builtRegistry.status !== 'ready') {
    throw new Error('Windows native registry addon is unavailable')
  }
  return builtRegistry.registry
}

const tempDirs: string[] = []
const cachedModulePaths: string[] = []

afterEach(() => {
  for (const modulePath of cachedModulePaths.splice(0)) {
    delete nodeRequire.cache[modulePath]
  }
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function loadRegistryPackageWithSeededAddon(addonExports: unknown): WindowsNativeRegistryModule {
  const packageDir = mkdtempSync(join(tmpdir(), 'orca-win-reg-contract-'))
  tempDirs.push(packageDir)
  copyFileSync(join(repoRoot, 'native/windows-registry/index.js'), join(packageDir, 'index.js'))
  const addonDir = join(packageDir, 'build', 'Release')
  mkdirSync(addonDir, { recursive: true })
  const addonPath = join(addonDir, 'orca_windows_registry.node')
  writeFileSync(addonPath, '')
  const resolvedAddonPath = nodeRequire.resolve(addonPath)
  const resolvedIndexPath = nodeRequire.resolve(join(packageDir, 'index.js'))
  cachedModulePaths.push(resolvedAddonPath, resolvedIndexPath)
  const seededModule = new Module(resolvedAddonPath)
  seededModule.filename = resolvedAddonPath
  seededModule.loaded = true
  seededModule.exports = addonExports
  nodeRequire.cache[resolvedAddonPath] = seededModule
  const loaded: unknown = nodeRequire(resolvedIndexPath)
  if (!isWindowsNativeRegistryModule(loaded)) {
    throw new Error('Loaded @orca/windows-registry package does not match expected module shape')
  }
  return loaded
}

describe('windows native registry addon error contract', () => {
  it.runIf(builtRegistry.status !== 'skip')('returns null only for an absent key', () => {
    const registry = requireBuiltRegistry()
    expect(
      registry.getRegistryKey(registry.HK.LM, 'SOFTWARE\\OrcaAbsentKeyForContractTest\\Nope')
    ).toBeNull()
  })

  it.runIf(builtRegistry.status !== 'skip')(
    'throws instead of returning null when a key exists but cannot be read',
    () => {
      const registry = requireBuiltRegistry()
      // HKLM\SECURITY exists on every Windows install and is readable only by SYSTEM, so a
      // user-mode open fails with ERROR_ACCESS_DENIED rather than ERROR_FILE_NOT_FOUND.
      expect(() => registry.getRegistryKey(registry.HK.LM, 'SECURITY')).toThrow(
        /RegOpenKeyExW failed/
      )
    }
  )

  it('rejects a stale pre-contract addon at runtime so managed policy fails closed', async () => {
    const staleRegistry = loadRegistryPackageWithSeededAddon({ getKey: () => null })
    const regExeBlocked = async () => {
      throw new Error('spawn blocked by AppLocker')
    }

    expect(() => staleRegistry.getRegistryKey(staleRegistry.HK.LM, 'SECURITY')).toThrow(
      /Stale @orca\/windows-registry native addon/
    )
    // Repeat call must still fail closed (stale binary must never be cached).
    const policy = await readWindowsManagedPolicy(undefined, regExeBlocked, (path) =>
      staleRegistry.getRegistryKey(staleRegistry.HK.LM, path)
    )
    expect(policy.status).toBe('invalid')

    const wrongVersionRegistry = loadRegistryPackageWithSeededAddon({
      getKey: () => null,
      contractVersion: 1
    })
    expect(() =>
      wrongVersionRegistry.getRegistryKey(wrongVersionRegistry.HK.LM, 'SECURITY')
    ).toThrow(/contractVersion=1, expected 2/)

    const currentRegistry = loadRegistryPackageWithSeededAddon({
      getKey: () => null,
      contractVersion: 2
    })
    const unmanagedPolicy = await readWindowsManagedPolicy(undefined, regExeBlocked, (path) =>
      currentRegistry.getRegistryKey(currentRegistry.HK.LM, path)
    )
    expect(unmanagedPolicy).toEqual({ status: 'none' })
  })

  it('flags stale, partial-contract, and wrong-architecture addon binaries in native probes', async () => {
    const { assertPackagedWindowsRegistryAddon, assertWindowsRegistryAddonBinary } = nodeRequire(
      join(repoRoot, 'config/scripts/native-build/windows/windows-registry-contract.cjs')
    )
    const { peImage } =
      await import('../../../config/scripts/native-build/windows/windows-pe-image-fixture.mjs')

    const makePackageWithBinary = (bytes: Buffer): string => {
      const packageDir = mkdtempSync(join(tmpdir(), 'orca-win-reg-bin-'))
      tempDirs.push(packageDir)
      const releaseDir = join(packageDir, 'build', 'Release')
      mkdirSync(releaseDir, { recursive: true })
      writeFileSync(join(releaseDir, 'orca_windows_registry.node'), bytes)
      return packageDir
    }

    const preFailClosedDir = makePackageWithBinary(peImage({ arch: 'x64' }))
    expect(() =>
      assertWindowsRegistryAddonBinary({ packageDir: preFailClosedDir, platform: 'win32' })
    ).toThrow(/stale build/)

    const missingContractVersionDir = makePackageWithBinary(
      Buffer.concat([peImage({ arch: 'x64' }), Buffer.from('RegOpenKeyExW failed with status ')])
    )
    expect(() =>
      assertWindowsRegistryAddonBinary({ packageDir: missingContractVersionDir, platform: 'win32' })
    ).toThrow(/contractVersion/)

    const validX64Bytes = Buffer.concat([
      peImage({ arch: 'x64' }),
      Buffer.from('RegOpenKeyExW failed with status '),
      Buffer.from('contractVersion')
    ])
    const validX64Dir = makePackageWithBinary(validX64Bytes)
    expect(() =>
      assertWindowsRegistryAddonBinary({ packageDir: validX64Dir, platform: 'win32', arch: 'x64' })
    ).not.toThrow()
    expect(() =>
      assertWindowsRegistryAddonBinary({
        packageDir: validX64Dir,
        platform: 'win32',
        arch: 'arm64'
      })
    ).toThrow(/expected win32-arm64/)
    expect(() =>
      assertWindowsRegistryAddonBinary({ packageDir: preFailClosedDir, platform: 'linux' })
    ).not.toThrow()

    const resourcesDir = mkdtempSync(join(tmpdir(), 'orca-win-reg-pkg-'))
    tempDirs.push(resourcesDir)
    const packagedReleaseDir = join(
      resourcesDir,
      'node_modules',
      '@orca',
      'windows-registry',
      'build',
      'Release'
    )
    mkdirSync(packagedReleaseDir, { recursive: true })
    writeFileSync(join(packagedReleaseDir, 'orca_windows_registry.node'), validX64Bytes)
    expect(() => assertPackagedWindowsRegistryAddon(resourcesDir, 1)).not.toThrow()
    expect(() => assertPackagedWindowsRegistryAddon(resourcesDir, 3)).toThrow(
      /expected win32-arm64/
    )
    expect(() => assertPackagedWindowsRegistryAddon(resourcesDir, 99)).toThrow(/unsupported/)
  })
})
