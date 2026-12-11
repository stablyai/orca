import { homedir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getPath: vi.fn(() => ''),
    setPath: vi.fn(),
    quit: vi.fn(),
    exit: vi.fn(),
    commandLine: { appendSwitch: vi.fn(), getSwitchValue: vi.fn(() => '') }
  }
}))

describe('patchPackagedProcessPath Windows package-manager bins', () => {
  const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform')
  const originalPath = process.env.PATH
  const originalPathCapital = process.env.Path

  function setPlatform(platform: NodeJS.Platform): void {
    Object.defineProperty(process, 'platform', { configurable: true, value: platform })
  }

  afterEach(() => {
    if (originalPlatform) {
      Object.defineProperty(process, 'platform', originalPlatform)
    }
    if (originalPath === undefined) {
      delete process.env.PATH
    } else {
      process.env.PATH = originalPath
    }
    if (originalPathCapital === undefined) {
      delete process.env.Path
    } else {
      process.env.Path = originalPathCapital
    }
    vi.resetModules()
  })

  it('appends npm, pnpm, and Yarn behind a user PATH that already contains .local/bin', async () => {
    const { app } = await import('electron')
    const { patchPackagedProcessPath } = await import('./configure-process')
    const home = homedir()
    const localBin = join(home, '.local', 'bin')
    const npm = join(home, 'AppData', 'Roaming', 'npm')
    const pnpm = join(home, 'AppData', 'Local', 'pnpm')
    const yarn = join(home, 'AppData', 'Local', 'Yarn', 'bin')
    const volta = join(home, '.volta', 'bin')
    const system = 'C:\\Windows\\System32'

    setPlatform('win32')
    Object.defineProperty(app, 'isPackaged', { configurable: true, value: true })
    delete process.env.Path
    process.env.PATH = `${localBin};${system}`

    patchPackagedProcessPath()

    const segments = (process.env.PATH ?? '').split(';')
    expect(segments.indexOf(volta)).toBeGreaterThan(-1)
    expect(segments.indexOf(volta)).toBeLessThan(segments.indexOf(system))
    for (const fallback of [npm, pnpm, yarn]) {
      expect(segments.indexOf(fallback)).toBeGreaterThan(segments.indexOf(localBin))
      expect(segments.indexOf(fallback)).toBeGreaterThan(segments.indexOf(system))
    }
  })

  it('keeps the .local/bin seed and runtime shims ahead of the appended npm bins', async () => {
    const { app } = await import('electron')
    const { patchPackagedProcessPath } = await import('./configure-process')
    const home = homedir()
    const localBin = join(home, '.local', 'bin')
    const npm = join(home, 'AppData', 'Roaming', 'npm')
    const volta = join(home, '.volta', 'bin')
    const system = 'C:\\Windows\\System32'

    setPlatform('win32')
    Object.defineProperty(app, 'isPackaged', { configurable: true, value: true })
    delete process.env.Path
    process.env.PATH = system

    patchPackagedProcessPath()

    const segments = (process.env.PATH ?? '').split(';')
    expect(segments.indexOf(volta)).toBeGreaterThan(-1)
    expect(segments.indexOf(volta)).toBeLessThan(segments.indexOf(localBin))
    expect(segments.indexOf(localBin)).toBeLessThan(segments.indexOf(system))
    expect(segments.indexOf(npm)).toBeGreaterThan(segments.indexOf(system))
  })
})
