import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { getRegistryKey } = vi.hoisted(() => ({
  getRegistryKey: vi.fn((_root: number, _path: string): object | null => null)
}))

vi.mock('../../windows/windows-native-registry', () => ({
  loadWindowsNativeRegistry: () => ({ HK: { CU: 1, LM: 2 }, getRegistryKey })
}))
vi.mock('@orca/process-host', () => ({ runProcess: vi.fn() }))

const platform = process.platform

/** The addon's contract: null for an absent key, a throw for any other failure. */
function keys(found: Record<'WSLService' | 'LxssManager', 'present' | 'absent' | 'denied'>): void {
  getRegistryKey.mockImplementation((_root, path) => {
    const state = path.endsWith('WSLService') ? found.WSLService : found.LxssManager
    if (state === 'denied') {
      throw new Error('RegOpenKeyExW failed with status 5')
    }
    return state === 'present' ? {} : null
  })
}

beforeEach(() => {
  vi.resetModules()
  Object.defineProperty(process, 'platform', { value: 'win32' })
})

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: platform })
})

describe("the WSL services' registry keys", () => {
  it('finds LxssManager even when WSLService cannot be read', async () => {
    keys({ WSLService: 'denied', LxssManager: 'present' })
    const installation = await import('./wsl-installation')
    expect(installation.peekWslInstallation()).toBe('present')
  })

  it('rules WSL out only when both keys were read as absent', async () => {
    keys({ WSLService: 'denied', LxssManager: 'absent' })
    const unreadable = await import('./wsl-installation')
    expect(unreadable.wslServiceRegistryReadable()).toBe(false)
    vi.resetModules()
    keys({ WSLService: 'absent', LxssManager: 'absent' })
    const absent = await import('./wsl-installation')
    expect(absent.wslServiceRegistryReadable()).toBe(true)
    expect(absent.peekWslInstallation()).toBeNull()
  })
})
