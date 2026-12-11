import { homedir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { patchPackagedProcessPath } from '../../startup/configure-process'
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
const userTools = 'C:\\Users\\me\\tools'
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

beforeEach(() => {
  Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
  delete process.env.Path
  registryPaths.machine = system
  registryPaths.user = localBin
  invalidatePersistedWindowsPathCache()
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
  '%s env keeps the registry .local\\bin ahead of the appended npm seed (#64287)',
  async (_label, mergedPath) => {
    process.env.PATH = system
    patchPackagedProcessPath()

    const segments = await mergedPath()

    expect(segments.indexOf(localBin)).toBeGreaterThan(-1)
    expect(segments.indexOf(localBin)).toBeLessThan(segments.indexOf(npmBin))
    expect(segments.indexOf(join(home, '.volta', 'bin'))).toBeLessThan(segments.indexOf(system))
  }
)

it.each(helpers)(
  '%s env keeps a deliberately prepended dir ahead of the registry PATH',
  async (_label, mergedPath) => {
    process.env.PATH = `${userTools};${system};${npmBin}`

    expect(await mergedPath()).toEqual([userTools, system, localBin, npmBin])
  }
)
