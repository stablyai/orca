import type * as ChildProcessModule from 'node:child_process'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { SshTarget } from '../../../shared/remote-runtime/ssh/ssh-types'
import { runSshG } from '../config/ssh-g-config-resolution'
import { invalidatePersistedWindowsPathCache } from '../../pty/environment/windows-environment-path'
import { spawnSystemSshCommand } from './system-ssh-command'

const { runProcessMock, spawnMock } = vi.hoisted(() => ({
  runProcessMock: vi.fn(),
  spawnMock: vi.fn()
}))

vi.mock('@orca/process-host', () => ({ runProcess: runProcessMock }))
vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof ChildProcessModule>()
  return { ...actual, spawn: spawnMock }
})
vi.mock('../../pty/environment/windows-path-registry-reader', () => ({
  readWindowsPathRegistry: () => [
    { failed: false, value: 'C:\\Windows\\System32;C:\\Program Files\\Git\\cmd' },
    {
      failed: false,
      value: 'C:\\Users\\me\\.local\\bin;C:\\Users\\me\\AppData\\Local\\Programs\\Python\\Python312'
    }
  ]
}))

const originalPlatform = process.platform
const originalPathEntries = Object.entries(process.env).filter(
  ([key]) => key.toLowerCase() === 'path'
)

function clearProcessPath(): void {
  for (const key of Object.keys(process.env)) {
    if (key.toLowerCase() === 'path') {
      delete process.env[key]
    }
  }
}

function createFakeChildProcess() {
  return Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    pid: 1234,
    kill: vi.fn()
  })
}

beforeEach(() => {
  runProcessMock.mockReset()
  spawnMock.mockReset()
  invalidatePersistedWindowsPathCache()
})

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true })
  invalidatePersistedWindowsPathCache()
  vi.unstubAllEnvs()
  clearProcessPath()
  for (const [key, value] of originalPathEntries) {
    if (value !== undefined) {
      process.env[key] = value
    }
  }
})

it('merges persisted Windows user and machine PATH into system SSH child environments', async () => {
  Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
  clearProcessPath()
  process.env.Path = 'C:\\Windows\\System32;C:\\Inherited\\bin'
  vi.stubEnv('KEEP_ME', '1')
  const expectedPath = [
    'C:\\Inherited\\bin',
    'C:\\Windows\\System32',
    'C:\\Program Files\\Git\\cmd',
    'C:\\Users\\me\\.local\\bin',
    'C:\\Users\\me\\AppData\\Local\\Programs\\Python\\Python312'
  ].join(';')

  runProcessMock.mockResolvedValue({ code: 1, stdout: '', stderr: '', timedOut: false })
  await runSshG(['-G', '--', 'example.test'])
  const probeEnv = runProcessMock.mock.calls[0]?.[0]?.env
  expect(probeEnv?.Path).toBe(expectedPath)
  expect(probeEnv?.KEEP_ME).toBe('1')
  expect(Object.keys(probeEnv ?? {}).filter((key) => key.toLowerCase() === 'path')).toEqual([
    'Path'
  ])
  expect(probeEnv).not.toBe(process.env)

  spawnMock.mockReturnValue(createFakeChildProcess())
  const target = {
    id: 'test',
    label: 'test',
    host: 'example.test',
    port: 22,
    username: 'me'
  } as SshTarget
  spawnSystemSshCommand(target, 'echo ok', { env: { SSH_ASKPASS: 'C:\\askpass.cmd' } })
  const spawnOptions = spawnMock.mock.calls[0]?.[2]
  expect(spawnOptions?.env.Path).toBe(expectedPath)
  expect(spawnOptions?.env.SSH_ASKPASS).toBe('C:\\askpass.cmd')
  expect(spawnOptions?.env.KEEP_ME).toBe('1')
  expect(process.env.Path).toBe('C:\\Windows\\System32;C:\\Inherited\\bin')
})
