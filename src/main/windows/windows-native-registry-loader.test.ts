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
  ORCA_APP_RESOURCES_PATH_ENV: 'ORCA_APP_RESOURCES_PATH',
  installSiblingDir: () => '/slot',
  installSiblingRequire: () => requireFake
}))

const PACKAGE = { HK: { CU: 1, LM: 2 }, getRegistryKey: () => null }

function codeError(code: string): Error {
  return Object.assign(new Error(code), { code })
}

// The package as the app ships it: inside this checkout.
const PACKAGE_PATH = resolve(import.meta.dirname, '../../../native/windows-registry/index.js')
const isPackage = (id: string) => id === '@orca/windows-registry' || id.endsWith('index.js')

/** The fake require: `staged` answers for the slot's binding, the package always loads. */
function requireAnswers(staged: () => unknown, packagePath = PACKAGE_PATH): void {
  requireFake.mockImplementation((id) => (isPackage(id) ? PACKAGE : staged()))
  requireFake.resolve.mockImplementation(() => packagePath)
}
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
  it('fails closed in an orcad slot missing its binding, never searching parent node_modules', async () => {
    vi.stubEnv('ORCA_ORCAD_SLOT_BUNDLE', '1')
    requireAnswers(() => {
      throw codeError('MODULE_NOT_FOUND')
    })
    const { loadWindowsNativeRegistry } = await import('./windows-native-registry')
    expect(() => loadWindowsNativeRegistry()).toThrow(/missing windows-registry.node/)
    expect(packageCalls()).toHaveLength(0)
  })

  it('allows packaged desktop Bun AOT to resolve inside ORCA_APP_RESOURCES_PATH and still refuses outside', async () => {
    bun.compiled = true
    const appResources = resolve(import.meta.dirname, '../../..')
    vi.stubEnv('ORCA_APP_RESOURCES_PATH', appResources)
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
