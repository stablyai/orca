import { homedir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { patchPackagedProcessPath } from '../../startup/configure-process'
import {
  _resetHydrateShellPathCache,
  mergePathSegments
} from '../../startup/shell-environment/hydrate-shell-path'
import { hostShellEnvironment } from '../../runtime/agent-session/environment/structured-agent-shell-environment'
import {
  invalidatePersistedWindowsPathCache,
  mergePersistedWindowsPath
} from './windows-environment-path'

const { registryPaths } = vi.hoisted(() => ({ registryPaths: { machine: '', user: '' } }))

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
vi.mock('./windows-path-registry-reader', () => ({
  readWindowsPathRegistry: () => [
    { failed: false, value: registryPaths.machine },
    { failed: false, value: registryPaths.user }
  ]
}))
vi.mock('../../startup/shell-environment/login-shell-environment', () => ({
  resolveLoginShellEnvironment: async () => ({ PATH: process.env.PATH }),
  loginShellEnvironmentRevision: () => 0
}))

const home = homedir()
const system = 'C:\\Windows\\System32'
const localBin = join(home, '.local', 'bin')
const npmBin = join(home, 'AppData', 'Roaming', 'npm')
const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform')
const originalPath = process.env.PATH
const originalPathCapital = process.env.Path

const helpers: [string, () => Promise<string[]>][] = [
  [
    'PTY',
    async () => {
      const env = { ...process.env }
      mergePersistedWindowsPath(env)
      return (env.PATH ?? '').split(';')
    }
  ],
  ['chat', async () => ((await hostShellEnvironment()).PATH ?? '').split(';')]
]

/** Packaged startup: seed PATH, then hydrate from the launch PATH the registry produced. */
function startWithRegistryUserPath(userPath: string): void {
  registryPaths.user = userPath
  const launchPath = [system, userPath]
  process.env.PATH = launchPath.join(';')
  patchPackagedProcessPath()
  mergePathSegments(launchPath)
}

beforeEach(() => {
  Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
  delete process.env.Path
  registryPaths.machine = system
  invalidatePersistedWindowsPathCache()
  _resetHydrateShellPathCache()
})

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

it.each(helpers)(
  '%s env keeps a registry .local\\bin ahead of the appended npm seed (#64287)',
  async (_label, mergedPath) => {
    startWithRegistryUserPath(localBin)

    const segments = await mergedPath()

    expect(segments.indexOf(localBin)).toBeGreaterThan(-1)
    expect(segments.indexOf(localBin)).toBeLessThan(segments.indexOf(npmBin))
  }
)

it.each(helpers)(
  '%s env keeps an unregistered .local\\bin ahead of a registry npm dir',
  async (_label, mergedPath) => {
    startWithRegistryUserPath(npmBin)

    const segments = await mergedPath()

    expect(segments.indexOf(localBin)).toBeGreaterThan(-1)
    expect(segments.indexOf(localBin)).toBeLessThan(segments.indexOf(npmBin))
  }
)

it.each(helpers)(
  '%s env keeps version-manager shims ahead of the registry PATH',
  async (_label, mergedPath) => {
    startWithRegistryUserPath(localBin)

    const segments = await mergedPath()

    for (const shim of [join(home, '.volta', 'bin'), join(home, '.asdf', 'shims')]) {
      expect(segments.indexOf(shim)).toBeGreaterThan(-1)
      expect(segments.indexOf(shim)).toBeLessThan(segments.indexOf(system))
    }
  }
)
