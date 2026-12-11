import { homedir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { patchPackagedProcessPath } from './configure-process'

vi.mock('electron', () => ({
  app: {
    isPackaged: true,
    getPath: vi.fn(() => ''),
    setPath: vi.fn(),
    quit: vi.fn(),
    exit: vi.fn(),
    commandLine: { appendSwitch: vi.fn(), getSwitchValue: vi.fn(() => '') }
  }
}))

const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform')
const originalPath = process.env.PATH
const originalPathCapital = process.env.Path

afterEach(() => {
  if (originalPlatform) {
    Object.defineProperty(process, 'platform', originalPlatform)
  }
  process.env.PATH = originalPath
  if (originalPathCapital === undefined) {
    delete process.env.Path
  } else {
    process.env.Path = originalPathCapital
  }
})

it('prepends Windows shims and appends npm, pnpm, and Yarn bins behind the inherited PATH', () => {
  const home = homedir()
  const system = 'C:\\Windows\\System32'
  Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
  delete process.env.Path
  process.env.PATH = system

  patchPackagedProcessPath()

  const segments = (process.env.PATH ?? '').split(';')
  for (const shim of [join(home, '.volta', 'bin'), join(home, '.local', 'bin')]) {
    expect(segments.indexOf(shim)).toBeGreaterThan(-1)
    expect(segments.indexOf(shim)).toBeLessThan(segments.indexOf(system))
  }
  for (const fallback of [
    join(home, 'AppData', 'Roaming', 'npm'),
    join(home, 'AppData', 'Local', 'pnpm'),
    join(home, 'AppData', 'Local', 'Yarn', 'bin')
  ]) {
    expect(segments.indexOf(fallback)).toBeGreaterThan(segments.indexOf(system))
  }
})
