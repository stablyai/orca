import { afterEach, describe, expect, it, vi } from 'vitest'
import { join, resolve } from 'node:path'

const originalPlatform = process.platform
const originalResourcesPath = process.resourcesPath

function setPlatform(platform: NodeJS.Platform): void {
  Object.defineProperty(process, 'platform', { value: platform, configurable: true })
}

function setResourcesPath(resourcesPath: string): void {
  Object.defineProperty(process, 'resourcesPath', { value: resourcesPath, configurable: true })
}

async function loadSnapshotModule(options: {
  platform?: NodeJS.Platform
  isPackaged?: boolean
  appPath?: string
  resourcesPath?: string
  requireImpl: (id: string) => unknown
}) {
  vi.resetModules()
  setPlatform(options.platform ?? 'darwin')
  if (options.resourcesPath !== undefined) {
    setResourcesPath(options.resourcesPath)
  }
  const requireFn = vi.fn(options.requireImpl)
  vi.doMock('../../../shared/app-lifecycle/app-environment', () => ({
    getAppEnvironment: () => ({
      isPackaged: () => options.isPackaged ?? false,
      getAppPath: () => options.appPath ?? '/repo/orca'
    })
  }))
  vi.doMock('node:module', () => ({
    createRequire: () => requireFn
  }))
  const mod = await import('./macos-keyboard-layout-snapshot')
  return { readMacKeyboardLayoutSnapshot: mod.readMacKeyboardLayoutSnapshot, requireFn }
}

afterEach(() => {
  setPlatform(originalPlatform)
  setResourcesPath(originalResourcesPath)
  vi.restoreAllMocks()
  vi.resetModules()
})

describe('readMacKeyboardLayoutSnapshot', () => {
  it('returns null off darwin without loading the native addon', async () => {
    const { readMacKeyboardLayoutSnapshot, requireFn } = await loadSnapshotModule({
      platform: 'linux',
      requireImpl: () => {
        throw new Error('should not load on linux')
      }
    })

    expect(readMacKeyboardLayoutSnapshot()).toBeNull()
    expect(requireFn).not.toHaveBeenCalled()
  })

  it('reads fresh snapshots on every call from out/native in dev mode', async () => {
    const first = {
      inputSourceId: 'com.apple.keylayout.ABC',
      layoutSourceId: 'com.apple.keylayout.ABC',
      keyCharacters: { KeyV: { unmodified: 'v', shifted: 'V' } }
    }
    const second = {
      inputSourceId: 'com.apple.keylayout.Dvorak',
      layoutSourceId: 'com.apple.keylayout.Dvorak',
      keyCharacters: { Period: { unmodified: 'v', shifted: 'V' } }
    }
    const readSnapshot = vi.fn().mockReturnValueOnce(first).mockReturnValueOnce(second)

    const { readMacKeyboardLayoutSnapshot, requireFn } = await loadSnapshotModule({
      isPackaged: false,
      appPath: '/repo/orca',
      requireImpl: () => ({ readSnapshot })
    })

    expect(readMacKeyboardLayoutSnapshot()).toEqual(first)
    expect(readMacKeyboardLayoutSnapshot()).toEqual(second)
    expect(requireFn).toHaveBeenCalledTimes(1)
    expect(requireFn).toHaveBeenCalledWith(
      join('/repo/orca', 'out/native', 'orca_keyboard_layout.node')
    )
  })

  it('falls back to ../native for unpackaged out/main launches only on MODULE_NOT_FOUND', async () => {
    const expected = {
      inputSourceId: 'com.apple.keylayout.German',
      layoutSourceId: 'com.apple.keylayout.German',
      keyCharacters: { KeyZ: { unmodified: 'y', shifted: 'Y' } }
    }
    const expectedPrimary = join('/repo/orca/out/main', 'out/native', 'orca_keyboard_layout.node')
    const expectedSibling = resolve(
      '/repo/orca/out/main',
      '..',
      'native',
      'orca_keyboard_layout.node'
    )

    const { readMacKeyboardLayoutSnapshot, requireFn } = await loadSnapshotModule({
      isPackaged: false,
      appPath: '/repo/orca/out/main',
      requireImpl: (id) => {
        if (id === expectedPrimary) {
          throw Object.assign(new Error('not found'), { code: 'MODULE_NOT_FOUND' })
        }
        return { readSnapshot: () => expected }
      }
    })

    expect(readMacKeyboardLayoutSnapshot()).toEqual(expected)
    expect(requireFn).toHaveBeenNthCalledWith(1, expectedPrimary)
    expect(requireFn).toHaveBeenNthCalledWith(2, expectedSibling)
  })

  it('loads from process.resourcesPath when packaged', async () => {
    const expected = {
      inputSourceId: 'com.apple.keylayout.US',
      layoutSourceId: 'com.apple.keylayout.US',
      keyCharacters: {}
    }
    const { readMacKeyboardLayoutSnapshot, requireFn } = await loadSnapshotModule({
      isPackaged: true,
      resourcesPath: '/Applications/Orca.app/Contents/Resources',
      requireImpl: () => ({ readSnapshot: () => expected })
    })

    expect(readMacKeyboardLayoutSnapshot()).toEqual(expected)
    expect(requireFn).toHaveBeenCalledWith(
      join('/Applications/Orca.app/Contents/Resources', 'orca_keyboard_layout.node')
    )
  })

  it('caches load failures, warns once, and does not retry on non-MODULE_NOT_FOUND errors', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const { readMacKeyboardLayoutSnapshot, requireFn } = await loadSnapshotModule({
      isPackaged: false,
      appPath: '/repo/orca/out/main',
      requireImpl: () => {
        throw Object.assign(new Error('ABI mismatch'), { code: 'ERR_DLOPEN_FAILED' })
      }
    })

    expect(readMacKeyboardLayoutSnapshot()).toBeNull()
    expect(readMacKeyboardLayoutSnapshot()).toBeNull()
    expect(requireFn).toHaveBeenCalledTimes(1)
    expect(warn).toHaveBeenCalledTimes(1)
  })

  it('returns null and warns once when readSnapshot throws at runtime', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const readSnapshot = vi.fn(() => {
      throw new Error('TIS failure')
    })
    const { readMacKeyboardLayoutSnapshot } = await loadSnapshotModule({
      requireImpl: () => ({ readSnapshot })
    })

    expect(readMacKeyboardLayoutSnapshot()).toBeNull()
    expect(readMacKeyboardLayoutSnapshot()).toBeNull()
    expect(readSnapshot).toHaveBeenCalledTimes(2)
    expect(warn).toHaveBeenCalledTimes(1)
  })
})
