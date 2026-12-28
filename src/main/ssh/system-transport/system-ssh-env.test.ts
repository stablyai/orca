import type * as ChildProcessModule from 'node:child_process'
import { EventEmitter } from 'node:events'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { SshTarget } from '#shared/remote-runtime/ssh/ssh-types'
import { parseSshGOutput, runSshG } from '../config/ssh-g-config-resolution'
import { readSshHostProxyEnvironment } from '../remote-host/ssh-host-proxy-environment'
import { invalidatePersistedWindowsPathCache } from '../../pty/environment/windows-environment-path'
import { openSystemSshForwardChannel, spawnSystemSshCommand } from './system-ssh-command'
import { splitOpenSshArguments } from '../config/ssh-config-arguments'
import { runSftpBatch } from './file-transfer/system-ssh-sftp-transfer'
import { getSystemSshBuildArgsFromOperationOptions } from './system-ssh-args'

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

function lookupFixture() {
  const dir = mkdtempSync(join(tmpdir(), 'orca lookup '))
  const login = {
    sshPath,
    lookupFile: join(dir, 'known_hosts'),
    disableControlMaster: true,
    resolvedConfig: parseSshGOutput('hostname example.test\nport 2222\nuser me'),
    hostKeyPolicy: {
      strict: true,
      knownHostsKey: 'test',
      supportsKnownHostsCommand: true,
      refreshTrust: async () => undefined
    }
  }
  const record = (args: string[]) => {
    const option = args.find((arg) => arg.startsWith('KnownHostsCommand='))
    const file = splitOpenSshArguments(option!.slice('KnownHostsCommand='.length)).at(-1)!
    if (!file.startsWith(`${login.lookupFile.replaceAll('\\', '/')}.`)) {
      throw new Error('missing per-login lookup file')
    }
    writeFileSync(file, '', { flag: 'wx' })
    return file
  }
  return { dir, login, record }
}

it.each([0, 1])('releases an SFTP lookup receipt after client exit %s', async (code) => {
  const { dir, login, record } = lookupFixture()
  vi.stubEnv('ORCA_SYSTEM_SFTP_PATH', 'fixture-sftp')
  let file = ''
  runProcessMock.mockImplementationOnce(async ({ args }: { args: string[] }) => {
    file = record(args)
    return { code, stderr: code ? 'fixture failure' : '', signal: null }
  })
  try {
    const batch = runSftpBatch(target, ['quit'], getSystemSshBuildArgsFromOperationOptions(login))
    await (code ? expect(batch).rejects.toThrow('fixture failure') : batch)
    expect(file).not.toBe('')
    expect(existsSync(file)).toBe(false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

it('removes only the exiting process lookup receipt while another login is still using its own', async () => {
  const { dir, login, record } = lookupFixture()
  const child = createFakeChildProcess()
  const forwarding = createFakeChildProcess()
  spawnMock.mockReturnValueOnce(child).mockReturnValueOnce(forwarding)
  try {
    await spawnSystemSshCommand(target, 'echo ok', login)
    await openSystemSshForwardChannel(target, 'probe', login)
    const files = spawnMock.mock.calls.map(([, args]) => record(args))
    child.emit('exit', 0)
    child.emit('close', 0)
    await vi.waitFor(() => expect(existsSync(files[0]!)).toBe(false))
    expect(existsSync(files[1]!)).toBe(true)
    forwarding.emit('exit', 1)
    forwarding.emit('close', 1)
    await vi.waitFor(() => expect(existsSync(files[1]!)).toBe(false))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

it('keeps non-interactive SSH commands silent even when the session has askpass', async () => {
  spawnMock.mockReturnValue(createFakeChildProcess())
  await spawnSystemSshCommand(target, 'echo ok', {
    sshPath,
    disableControlMaster: true,
    resolvedConfig: parseSshGOutput('hostname example.test\nsecuritykeyprovider internal'),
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

it('does not spend the proxy probe deadline on a route credential prompt', async () => {
  vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] })
  const channel = Object.assign(new PassThrough(), {
    stdin: new PassThrough(),
    stderr: new PassThrough(),
    close: vi.fn()
  })
  const credentialWait = { env: {}, elapsedMs: () => performance.now(), dispose: () => {} }
  const exec = vi.fn(async () => channel)
  const probe = readSshHostProxyEnvironment(
    { usesSystemSshTransport: () => true, exec },
    undefined,
    { credentialWait }
  )
  try {
    await vi.advanceTimersByTimeAsync(11_000)
    expect(channel.close).not.toHaveBeenCalled()
    channel.emit('close', 0)
    expect(await probe).toEqual({})
    expect(exec).toHaveBeenCalledOnce()
  } finally {
    channel.emit('close', 0)
    await probe.catch(() => {})
    vi.useRealTimers()
  }
})

it('tags only the matching interactive command with its route operation', async () => {
  const credentialWait = {
    env: { ORCA_SSH_ASKPASS_OPERATION: 'fixture-operation' },
    elapsedMs: () => 0,
    dispose: () => {}
  }
  for (const nonInteractive of [false, true]) {
    spawnMock.mockReturnValue(createFakeChildProcess())
    await spawnSystemSshCommand(target, 'echo ok', {
      sshPath,
      disableControlMaster: true,
      env: { SSH_ASKPASS: 'fixture' },
      credentialWait,
      nonInteractive
    })
    const { env } = spawnMock.mock.lastCall![2]
    expect(env.ORCA_SSH_ASKPASS_OPERATION).toBe(nonInteractive ? undefined : 'fixture-operation')
    expect(env.SSH_ASKPASS).toBe(nonInteractive ? '' : 'fixture')
  }
})

it('keeps an unchecked fallback client usable without the SecurityKeyProvider option', async () => {
  spawnMock.mockReturnValue(createFakeChildProcess())
  await spawnSystemSshCommand(target, 'echo ok', {
    sshPath,
    disableControlMaster: true,
    resolvedConfig: parseSshGOutput('hostname example.test'),
    nonInteractive: true,
    env: { SSH_ASKPASS: 'fixture' }
  })
  const [executable, args, options] = spawnMock.mock.calls[0]!
  expect(executable).toBe(sshPath)
  expect(args).not.toContain('SecurityKeyProvider=none')
  expect(args).toContain('BatchMode=yes')
  expect(options.env.SSH_ASKPASS).toBe('')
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
