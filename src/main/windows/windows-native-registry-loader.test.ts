import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { requireFake } = vi.hoisted(() => {
  const fake = Object.assign(
    vi.fn((_id: string): unknown => null),
    { resolve: vi.fn((_id: string): string => '') }
  )
  return { requireFake: fake }
})

const bun = vi.hoisted(() => ({ compiled: false }))
vi.mock('../../shared/runtime/bun-compiled-executable', () => ({
  isBunCompiledExecutable: () => bun.compiled
}))
vi.mock('../../shared/runtime/install-sibling-require', () => ({
  TOPO_APP_RESOURCES_PATH_ENV: 'TOPO_APP_RESOURCES_PATH',
  installSiblingDir: () => '/slot',
  installSiblingRequire: () => requireFake
}))

const PACKAGE = { HK: { CU: 1, LM: 2 }, getRegistryKey: () => null }
const STAGED = { contractVersion: 2, getKey: () => null }

function codeError(code: string): Error {
  return Object.assign(new Error(code), { code })
}

// The package as the app ships it: inside this checkout.
const PACKAGE_PATH = resolve(import.meta.dirname, '../../../native/windows-registry/index.js')
const isPackage = (id: string) => id === '@topo/windows-registry' || id.endsWith('index.js')

/** The fake require: `staged` answers for the slot's binding, the package always loads. */
function requireAnswers(staged: () => unknown, packagePath = PACKAGE_PATH): void {
  requireFake.mockImplementation((id) => (isPackage(id) ? PACKAGE : staged()))
  requireFake.resolve.mockImplementation(() => packagePath)
}

const stagedCalls = () => requireFake.mock.calls.filter(([id]) => !isPackage(id))
const packageCalls = () => requireFake.mock.calls.filter(([id]) => isPackage(id))

beforeEach(() => {
  vi.resetModules()
  requireFake.mockReset()
  requireFake.resolve.mockReset()
  bun.compiled = false
})

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('loading the Windows registry binding', () => {
  it("prefers a slot's staged binding over the package", async () => {
    requireAnswers(() => STAGED)
    const { loadWindowsNativeRegistry } = await import('./windows-native-registry')
    expect(loadWindowsNativeRegistry()).not.toBe(PACKAGE)
    expect(packageCalls()).toHaveLength(0)
  })

  it('falls back to the package when nothing is staged (the desktop app)', async () => {
    requireAnswers(() => {
      throw codeError('MODULE_NOT_FOUND')
    })
    const { loadWindowsNativeRegistry } = await import('./windows-native-registry')
    expect(loadWindowsNativeRegistry()).toBe(PACKAGE)
    expect(loadWindowsNativeRegistry()).toBe(PACKAGE)
    expect(stagedCalls()).toHaveLength(1)
  })

  it('keeps failing on a staged binding that will not load, never trying the package', async () => {
    requireAnswers(() => {
      throw codeError('ERR_DLOPEN_FAILED')
    })
    const { loadWindowsNativeRegistry } = await import('./windows-native-registry')
    expect(() => loadWindowsNativeRegistry()).toThrow('ERR_DLOPEN_FAILED')
    expect(() => loadWindowsNativeRegistry()).toThrow('ERR_DLOPEN_FAILED')
    expect(stagedCalls()).toHaveLength(1)
    expect(packageCalls()).toHaveLength(0)
  })

  it('fails closed in an topod slot missing its binding, never searching parent node_modules', async () => {
    vi.stubEnv('TOPO_TOPOD_SLOT_BUNDLE', '1')
    requireAnswers(() => {
      throw codeError('MODULE_NOT_FOUND')
    })
    const { loadWindowsNativeRegistry } = await import('./windows-native-registry')
    expect(() => loadWindowsNativeRegistry()).toThrow(/missing windows-registry.node/)
    expect(packageCalls()).toHaveLength(0)
  })

  it('fails closed in a standalone Bun topod, whose main exe has no bundle define', async () => {
    bun.compiled = true
    requireAnswers(() => {
      throw codeError('MODULE_NOT_FOUND')
    })
    const { loadWindowsNativeRegistry } = await import('./windows-native-registry')
    expect(() => loadWindowsNativeRegistry()).toThrow(/missing windows-registry.node/)
    expect(packageCalls()).toHaveLength(0)
  })

  it('allows packaged desktop Bun AOT to resolve inside TOPO_APP_RESOURCES_PATH and still refuses outside', async () => {
    bun.compiled = true
    const appResources = resolve(import.meta.dirname, '../../..')
    vi.stubEnv('TOPO_APP_RESOURCES_PATH', appResources)
    requireAnswers(() => {
      throw codeError('MODULE_NOT_FOUND')
    })
    const { loadWindowsNativeRegistry } = await import('./windows-native-registry')
    expect(loadWindowsNativeRegistry()).toBe(PACKAGE)

    vi.resetModules()
    const planted = mkdtempSync(join(tmpdir(), 'planted-bun-aot-'))
    try {
      writeFileSync(join(planted, 'index.js'), '')
      requireAnswers(
        () => {
          throw codeError('MODULE_NOT_FOUND')
        },
        join(planted, 'index.js')
      )
      const mod = await import('./windows-native-registry')
      expect(() => mod.loadWindowsNativeRegistry()).toThrow(/outside the app/)
    } finally {
      rmSync(planted, { recursive: true, force: true })
    }
  })

  it('refuses a package resolved outside the app, as from a planted C:\\node_modules', async () => {
    const planted = mkdtempSync(join(tmpdir(), 'planted-node-modules-'))
    try {
      writeFileSync(join(planted, 'index.js'), '')
      requireAnswers(
        () => {
          throw codeError('MODULE_NOT_FOUND')
        },
        join(planted, 'index.js')
      )
      const { loadWindowsNativeRegistry } = await import('./windows-native-registry')
      expect(() => loadWindowsNativeRegistry()).toThrow(/outside the app/)
      expect(packageCalls()).toHaveLength(0)
    } finally {
      rmSync(planted, { recursive: true, force: true })
    }
  })
})
