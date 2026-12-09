import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { requireFake } = vi.hoisted(() => ({ requireFake: vi.fn((_id: string): unknown => null) }))

vi.mock('../../shared/runtime/install-sibling-require', () => ({
  installSiblingDir: () => '/slot',
  installSiblingRequire: () => requireFake
}))

const PACKAGE = { HK: { CU: 1, LM: 2 }, getRegistryKey: () => null }
const STAGED = { contractVersion: 2, getKey: () => null }

function codeError(code: string): Error {
  return Object.assign(new Error(code), { code })
}

/** The fake require: `staged` answers for the slot's binding, the package always loads. */
function requireAnswers(staged: () => unknown): void {
  requireFake.mockImplementation((id) => (id === '@orca/windows-registry' ? PACKAGE : staged()))
}

const stagedCalls = () => requireFake.mock.calls.filter(([id]) => id !== '@orca/windows-registry')
const packageCalls = () => requireFake.mock.calls.filter(([id]) => id === '@orca/windows-registry')

beforeEach(() => {
  vi.resetModules()
  requireFake.mockReset()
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

  it('fails closed in an orcad slot missing its binding, never searching parent node_modules', async () => {
    vi.stubEnv('ORCA_ORCAD_SLOT_BUNDLE', '1')
    requireAnswers(() => {
      throw codeError('MODULE_NOT_FOUND')
    })
    const { loadWindowsNativeRegistry } = await import('./windows-native-registry')
    expect(() => loadWindowsNativeRegistry()).toThrow(/missing windows-registry.node/)
    expect(packageCalls()).toHaveLength(0)
  })
})
