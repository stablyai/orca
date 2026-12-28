import type * as ChildProcessModule from 'node:child_process'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { SshTarget } from '#shared/remote-runtime/ssh/ssh-types'
import { runSshG } from '../config/ssh-g-config-resolution'
import { invalidatePersistedWindowsPathCache } from '../../pty/environment/windows-environment-path'
import { spawnSystemSshCommand } from './system-ssh-command'

const { readRegistryMock, runProcessMock, spawnMock } = vi.hoisted(() => ({
  readRegistryMock: vi.fn(),
  runProcessMock: vi.fn(),
  spawnMock: vi.fn()
}))

vi.mock('@orca/process-host', () => ({ runProcess: runProcessMock }))
vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof ChildProcessModule>()
  return { ...actual, spawn: spawnMock }
})
vi.mock('../../pty/environment/windows-path-registry-reader', () => ({
  readWindowsPathRegistry: readRegistryMock
}))

const target: SshTarget = {
  id: 'test',
  label: 'test',
  host: 'example.test',
  port: 22,
  username: 'me'
}
const sshPath = 'C:\\Windows\\System32\\OpenSSH\\ssh.exe'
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
  readRegistryMock.mockReset()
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
  readRegistryMock.mockReturnValue([
    { failed: false, value: 'C:\\Windows\\System32;C:\\Program Files\\Git\\cmd' },
    {
      failed: false,
      value: 'C:\\Users\\me\\.local\\bin;C:\\Users\\me\\AppData\\Local\\Programs\\Python\\Python312'
    }
  ])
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
  await spawnSystemSshCommand(target, 'echo ok', {
    sshPath,
    env: { SSH_ASKPASS: 'C:\\askpass.cmd' }
  })
  const spawnOptions = spawnMock.mock.calls[0]?.[2]
  expect(spawnOptions?.env.Path).toBe(expectedPath)
  expect(spawnOptions?.env.SSH_ASKPASS).toBe('C:\\askpass.cmd')
  expect(spawnOptions?.env.KEEP_ME).toBe('1')
  expect(process.env.Path).toBe('C:\\Windows\\System32;C:\\Inherited\\bin')
})

it('keeps non-interactive SSH commands silent even when the session has askpass', async () => {
  spawnMock.mockReturnValue(createFakeChildProcess())
  await spawnSystemSshCommand(target, 'echo ok', {
    sshPath,
    disableControlMaster: true,
    nonInteractive: true,
    env: { SSH_ASKPASS: 'fixture', ELECTRON_RUN_AS_NODE: '1' }
  })
  const [, args, options] = spawnMock.mock.calls[0]!
  expect(args).toContain('BatchMode=yes')
  expect(args).toContain('SecurityKeyProvider=none')
  expect(options.env).toMatchObject({
    SSH_ASKPASS: '',
    SSH_ASKPASS_REQUIRE: 'force',
    ELECTRON_RUN_AS_NODE: '1'
  })
})

it('supplies the persisted PATH through reg.exe when the native registry reader is missing', async () => {
  Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
  clearProcessPath()
  process.env.Path = 'C:\\Inherited\\bin'
  readRegistryMock.mockReturnValue(null)
  runProcessMock.mockImplementation(async ({ args }: { args: string[] }) => ({
    code: args[0] === 'query' ? 0 : 1,
    stdout: '',
    stdoutBytes: Buffer.from(
      args[1] === 'HKCU\\Environment' ? '    Path    REG_SZ    C:\\Python312\r\n' : ''
    ),
    stderr: '',
    timedOut: false
  }))

  await runSshG(['-G', '--', 'example.test'])
  spawnMock.mockReturnValue(createFakeChildProcess())
  await spawnSystemSshCommand(target, 'echo ok', { sshPath })

  const expectedPath = 'C:\\Inherited\\bin;C:\\Python312'
  expect(runProcessMock.mock.lastCall?.[0]?.env.Path).toBe(expectedPath)
  expect(spawnMock.mock.lastCall?.[2]?.env.Path).toBe(expectedPath)
})
