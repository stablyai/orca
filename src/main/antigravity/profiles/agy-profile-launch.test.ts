import type { SpawnSourceControlAgent } from '../../text-generation/source-control-text-generation-types'
import { discoverModelsLocal } from '../../text-generation/models/commit-message-model-discovery'
import { addOrcaWslInteropEnv } from '../../pty/shell-startup/wsl-orca-env'
import * as headless from './agy-headless-launch'
import { profileAccounts } from './antigravity-profile-accounts'
import { pinAgyWorkerPath } from './agy-worker-path'
import { buildAgentResumeStartupPlan } from '../../../shared/agent-launch/startup/tui-agent-resume-startup'
import { resolveAcpLaunchInvocation } from '../../acp/launch/acp-structured-launch-resolution'
import { ANTIGRAVITY_LAUNCH_SPEC } from '../antigravity-acp-launch-spec'
import * as routing from '../../../shared/shell/launch/agents/agy-shell-function'
import * as paths from '../../orca-profiles/profile-storage-paths'
import { runProcess } from '@orca/process-host'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { getPowerShellEscapeNativeArgsFunction } from '../../../shared/shell/launch/powershell-native-argument'
import { stripAgyHostEnvironment } from '../../../shared/shell/launch/agents/agy-guest-environment'
import {
  FISH_AGY_FUNCTION,
  POSIX_AGY_FUNCTION,
  POWERSHELL_AGY_FUNCTION
} from '../../../shared/shell/launch/agents/agy-shell-function'
import {
  ensureAntigravityProfileDir,
  writeAntigravityHostPointer,
  antigravityHostPointerPath
} from './antigravity-profile-paths'
import { resolveAgyProfileLaunch } from './agy-profile-launch'
import { installAgyLauncher, pinAgyCommand, routeAgyTerminal } from './agy-terminal-routing'
import * as capabilities from './agy-isolation-capability'

let data: string
async function select(id: string) {
  const { profileDir, appDataDir } = await ensureAntigravityProfileDir(data, id)
  await writeFile(join(appDataDir, 'antigravity-oauth-token'), '{}')
  await profileAccounts(data).edit((state) => ({
    accounts: [
      ...state.accounts.filter((a) => a.id !== id),
      {
        id,
        email: null,
        subject: id,
        authMethod: 'consumer',
        createdAt: 1,
        updatedAt: 1,
        needsReauth: false
      }
    ],
    selectedAccountId: id
  }))
  await writeAntigravityHostPointer(data, profileDir)
  return profileDir
}

it('allows a plain shell but requires sign-in before launching a migrated account', async () => {
  vi.spyOn(routing, 'agyProfileRoutingEnabled').mockReturnValue(true)
  const dir = await select('A')
  await profileAccounts(data).edit((state) => ({
    accounts: state.accounts.map((row) => ({ ...row, needsReauth: true })),
    selectedAccountId: 'A'
  }))
  await rm(dir, { recursive: true })
  await installAgyLauncher({}, data, null)
  await expect(pinAgyCommand('agy', 'posix', data)).rejects.toThrow(
    'Sign in again to use this Antigravity account.'
  )
})

beforeEach(async () => {
  data = await mkdtemp(join(tmpdir(), 'agy test $-'))
  vi.stubEnv('HOME', data)
  vi.spyOn(capabilities, 'probeAgyIsolationCapability').mockResolvedValue({
    status: 'supported',
    binaryPath: '/bin/agy',
    version: '1.5.24',
    supportsUnified: false
  })
})
afterEach(async () => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  await rm(data, { recursive: true, force: true })
})

it.each([false, true])(
  'keeps PowerShell 5.1 within CreateProcessW limits (routing %s)',
  async (enabled) => {
    vi.resetModules()
    const gate = await import('../../../shared/shell/launch/agents/agy-shell-function')
    vi.spyOn(gate, 'agyProfileRoutingEnabled').mockReturnValue(enabled)
    const { resolveWindowsShellLaunchArgs } =
      await import('../../providers/shell-launch/windows/shell-args')
    const shell = String.raw`C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe`
    const cwd = String.raw`C:\Users\runneradmin\AppData\Local\Temp\orca-serve-switch-123456\userData\home\orca\workspaces\repo\arapaima`
    const { shellArgs } = resolveWindowsShellLaunchArgs(shell, cwd, cwd)
    expect(
      Buffer.from(shellArgs.at(-1)!, 'base64').toString('utf16le').includes('Global:agy')
    ).toBe(enabled)
    const length = [shell, ...shellArgs].join(' ').length + 1
    expect(length).toBeLessThanOrEqual(31_000)
  }
)

it.skipIf(process.platform === 'win32')(
  'pins direct resumes while fresh nested launches follow the committed selection',
  async () => {
    const a = await select('A')
    const env = {
      AGY_ADC_AUTH: 'true',
      GEMINI_API_KEY: 'secret',
      ORCA_CLI_COMMAND: process.execPath
    }
    const launch = (pin: string, ...args: string[]) => resolveAgyProfileLaunch(data, pin, args, env)
    expect((await launch('current', '-p', 'a b')).args).toEqual([
      '--gemini_dir',
      a,
      '--app_data_dir',
      'antigravity-cli',
      '-p',
      'a b'
    ])
    const pinned = await pinAgyCommand("agy --conversation 'one two'", 'posix', data)
    expect(pinned).toBe(`"$ORCA_AGY_LAUNCHER" __agy-profile id:A --conversation 'one two'`)
    expect(await pinAgyCommand("cd 'a b' && env -u AGY_ADC_AUTH agy -p hi", 'posix', data)).toBe(
      `cd 'a b' && env -u AGY_ADC_AUTH "$ORCA_AGY_LAUNCHER" __agy-profile id:A -p hi`
    )
    const b = await select('B')
    const worker = await launch(pinned.split(' ')[2], '--conversation', 'one two')
    expect(worker.args).toEqual([
      '--gemini_dir',
      a,
      '--app_data_dir',
      'antigravity-cli',
      '--conversation',
      'one two'
    ])
    expect(worker.env).toMatchObject({ AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1', GEMINI_HOME: a })
    const logout = await resolveAgyProfileLaunch(data, 'current', ['logout'], {
      ...worker.env,
      AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '0'
    })
    expect(logout.env).toMatchObject({ AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1', GEMINI_HOME: a })
    expect(logout.args).toEqual(['--gemini_dir', a, '--app_data_dir', 'antigravity-cli', 'logout'])
    const nested = await resolveAgyProfileLaunch(data, 'current', ['acp'], worker.env)
    expect(nested.args).toEqual(['acp', '--gemini-dir', a, '--app-data-dir', 'antigravity-cli'])
    expect(worker.env).not.toHaveProperty('AGY_ADC_AUTH')
    expect(worker.env).not.toHaveProperty('GEMINI_API_KEY')
    expect(env).toEqual({
      AGY_ADC_AUTH: 'true',
      GEMINI_API_KEY: 'secret',
      ORCA_CLI_COMMAND: process.execPath
    })
    expect((await launch('current', 'acp', '--add-dir', 'a b')).args).toEqual([
      'acp',
      '--gemini-dir',
      b,
      '--app-data-dir',
      'antigravity-cli',
      '--add-dir',
      'a b'
    ])
    await rm(a, { recursive: true })
    await expect(launch('id:A')).rejects.toThrow()
  }
)

it.skipIf(process.platform === 'win32')(
  'keeps a System Default worker on its original login',
  async () => {
    await profileAccounts(data).select(null)
    const command = await pinAgyCommand('agy -p hello', 'posix', data)
    await select('A')
    await writeFile(join(data, 'agy'), '#!/bin/sh\n', { mode: 0o700 })
    const result = await resolveAgyProfileLaunch(data, command.split(' ')[2], ['-p', 'hello'], {
      PATH: data
    })
    expect(result.args).toEqual(['-p', 'hello'])
    expect(result.env.ORCA_AGY_PIN).toBe('default')
    await expect(resolveAgyProfileLaunch(data, 'current', [], result.env)).rejects.toThrow(
      'Recursive'
    )
  }
)

it('refuses directory aliases, unsupported binaries and corrupt selection before launch', async () => {
  await select('A')
  for (const name of [
    'gemini_dir',
    'gemini-dir',
    'app-data-dir',
    'app_data_dir',
    'GEMINI_DIR',
    'App-Data-Dir'
  ]) {
    for (const prefix of ['-', '--']) {
      for (const suffix of ['', '=elsewhere']) {
        await expect(
          resolveAgyProfileLaunch(data, 'current', ['acp', prefix + name + suffix], {})
        ).rejects.toThrow('override')
      }
    }
  }
  vi.mocked(capabilities.probeAgyIsolationCapability).mockResolvedValueOnce({
    status: 'unsupported-wrapper'
  })
  await expect(resolveAgyProfileLaunch(data, 'current', [], {})).rejects.toThrow(
    'unsupported-wrapper'
  )
  await rm(join(data, 'antigravity-profiles', '.accounts.json'))
  await writeFile(antigravityHostPointerPath(data), '../bad')
  await expect(resolveAgyProfileLaunch(data, 'current', [], {})).rejects.toThrow(
    'Antigravity account recovery is required.'
  )
})

it.skipIf(process.platform === 'win32')(
  'lists source control models with the selected private login',
  async () => {
    vi.spyOn(routing, 'agyProfileRoutingEnabled').mockReturnValue(true)
    vi.spyOn(paths, 'getProfileUserDataPath').mockReturnValue(data)
    const profile = await select('A')
    const spawnAgent = vi.fn<SpawnSourceControlAgent>(() => {
      throw new Error('Stop before launching the CLI')
    })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await discoverModelsLocal({
      agentId: 'antigravity',
      env: {
        ORCA_AGY_LAUNCHER: process.execPath,
        AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '0',
        GEMINI_API_KEY: 'host'
      },
      options: {},
      backslash: 'escape',
      spawnAgent
    })
    const [launch] = spawnAgent.mock.calls[0]
    expect(launch.args).toEqual(expect.arrayContaining([profile, 'models']))
    expect(launch.env).toMatchObject({
      GEMINI_HOME: profile,
      AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1'
    })
    expect(launch.env).not.toHaveProperty('GEMINI_API_KEY')
  }
)

it('preserves WSL credentials when private routing is disabled', () => {
  vi.spyOn(routing, 'agyProfileRoutingEnabled').mockReturnValue(false)
  const env = { GEMINI_API_KEY: 'guest', WSLENV: 'GEMINI_API_KEY/u:TERM' }
  addOrcaWslInteropEnv(env)
  expect(env.GEMINI_API_KEY).toBe('guest')
  expect(env.WSLENV.split(':')).toContain('GEMINI_API_KEY/u')
})

it('keeps desktop credentials and paths out of SSH and WSL', async () => {
  vi.spyOn(routing, 'agyProfileRoutingEnabled').mockReturnValue(true)
  const host = {
    ORCA_AGY_USER_DATA: data,
    ORCA_AGY_LAUNCHER: 'C:\\orca.exe',
    Gemini_Home: 'C:\\home',
    AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1',
    GEMINI_API_KEY: 'secret',
    TERM: 'xterm'
  }
  const markerless = {
    GemIni_Dir: 'desktop',
    AGY_TOKEN: 'secret',
    agy_cli_token_seeded: '1',
    JETSKI_OAUTH_TOKEN: 'secret',
    GOOGLE_OAUTH_ACCESS_TOKEN: 'secret',
    GEMINI_API_KEY: 'key',
    GOOGLE_APPLICATION_CREDENTIALS: 'desktop',
    AGY_ADC_AUTH: 'true',
    WSLENV: 'GEMINI_API_KEY/u:TERM:gemini_dir/p:Orca_Agy_Pin:AGY_CLI_TOKEN_SEEDED/u:AGY_TOKEN',
    AGY_CLI_DISABLE_AUTO_UPDATE: 'true'
  }
  const guest = {
    ...markerless,
    GEMINI_HOME: 'desktop',
    WSLENV: 'AgY_Token/u:JETSKI_OAUTH_TOKEN:TERM'
  }
  await routeAgyTerminal(undefined, 'posix', false, guest, {
    env: { GEMINI_HOME: '/home/guest/.gemini' }
  })
  expect(guest).toEqual({
    GEMINI_HOME: '/home/guest/.gemini',
    WSLENV: 'TERM',
    AGY_CLI_DISABLE_AUTO_UPDATE: 'true'
  })
  const interop = { ...markerless, GEMINI_HOME: 'desktop' }
  addOrcaWslInteropEnv(interop, guest)
  expect(interop.GEMINI_HOME).toBe('/home/guest/.gemini')
  expect(interop.WSLENV.split(':')).toContain('GEMINI_HOME/u')
  expect(interop.WSLENV).not.toMatch(/AGY_TOKEN|AGY_CLI_TOKEN_SEEDED|JETSKI_OAUTH_TOKEN/i)
  expect(interop).not.toHaveProperty('AGY_TOKEN')
  stripAgyHostEnvironment(markerless)
  expect(markerless).toEqual({ WSLENV: 'TERM', AGY_CLI_DISABLE_AUTO_UPDATE: 'true' })
  const wsl = { ...host }
  stripAgyHostEnvironment(wsl)
  expect(wsl).toEqual({ TERM: 'xterm' })
  expect(await routeAgyTerminal('agy -p task', 'posix', false, host)).toBe('agy -p task')
  expect(host).toEqual({ TERM: 'xterm' })
})

for (const [program, init, options] of [
  ['bash', POSIX_AGY_FUNCTION, ['--norc', '-c']],
  ['zsh', POSIX_AGY_FUNCTION, ['-f', '-c']],
  ['fish', FISH_AGY_FUNCTION, ['--no-config', '-c']],
  [
    'pwsh',
    `${getPowerShellEscapeNativeArgsFunction()}\n${POWERSHELL_AGY_FUNCTION}`,
    ['-NoProfile', '-Command']
  ]
] as const) {
  it.skipIf(process.platform === 'win32')(
    `forwards literal arguments in ${program} without evaluation`,
    async ({ skip }) => {
      const launcher = join(data, 'orca cli')
      await writeFile(
        launcher,
        `#!/bin/sh
printf '<%s>' "$@"
`,
        { mode: 0o700 }
      )
      await writeFile(join(data, 'agy'), '#!/bin/sh\nexit 42\n', { mode: 0o700 })
      const payload = 'a "quote" ; $(touch injected) `id` $HOME'
      const direct =
        program === 'pwsh' ? await pinAgyCommand(`agy -p '${payload}' ''`, 'powershell', data) : ''
      const legacy = direct ? `\n$PSNativeCommandArgumentPassing='Legacy'\n${direct}` : ''
      const result = await runProcess({
        program,
        args: [...options, `${init}\nagy -p '${payload}' ''${legacy}`],
        cwd: data,
        env: { HOME: data, PATH: `${data}:${process.env.PATH}`, ORCA_AGY_LAUNCHER: launcher },
        timeoutMs: 10000
      }).catch((error: unknown) => {
        if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
          return skip()
        }
        throw error
      })
      expect(result.stdout.trim(), result.stderr).toBe(
        `<__agy-profile><current><-p><${payload}><>${direct ? `<__agy-profile><default><-p><${payload}><>` : ''}`
      )
    }
  )
}

it.each(['A', 'default'])('rebuilds a saved %s resume after switching to B', async (id) => {
  vi.spyOn(routing, 'agyProfileRoutingEnabled').mockReturnValue(true)
  vi.spyOn(paths, 'getProfileUserDataPath').mockReturnValue(data)
  vi.spyOn(headless, 'appAgyLauncher').mockReturnValue(process.execPath)
  const a = id === 'A' ? await select('A') : null
  const config = { agentArgs: '', agentEnv: {} }
  await routeAgyTerminal('agy', 'posix', true, {}, { launchConfig: config })
  await select('B')
  const rebuild = async () => {
    const plan = buildAgentResumeStartupPlan({
      ...config,
      agent: 'antigravity',
      providerSession: { key: 'conversation_id', id: 'old' },
      platform: 'linux',
      cmdOverrides: {}
    })!
    return routeAgyTerminal(plan.launchCommand, 'posix', true, {}, plan)
  }
  expect(await rebuild()).toContain(
    `__agy-profile ${a ? 'id:A' : 'default'} '--conversation' 'old'`
  )
  if (a) {
    await rm(a, { recursive: true })
    await expect(rebuild()).rejects.toThrow('Missing profile')
  }
})

it.skipIf(process.platform === 'win32')(
  'preserves literal prompts and rejects ambiguous ACP invocations',
  async () => {
    await select('A')
    const run = (...args: string[]) =>
      resolveAgyProfileLaunch(data, 'current', args, { ORCA_AGY_LAUNCHER: process.execPath })
    expect((await run('-p', '--gemini-dir')).args.slice(-2)).toEqual(['-p', '--gemini-dir'])
    expect((await run('--', '--gemini-dir')).args.slice(-2)).toEqual(['--', '--gemini-dir'])
    await expect(run('--flag', 'acp')).rejects.toThrow('first argument')
    await expect(run('-p', 'prompt', '--gemini-dir')).rejects.toThrow('override')
  }
)

it('refuses a batch-only launcher for a managed PowerShell command', async () => {
  await select('A')
  vi.spyOn(routing, 'agyProfileRoutingEnabled').mockReturnValue(true)
  const env = {}
  await installAgyLauncher(env, data, 'orca.cmd')
  expect(env).toHaveProperty('ORCA_AGY_UNAVAILABLE', '1')
  await profileAccounts(data).select(null)
  const normal = {}
  await installAgyLauncher(normal, data, 'orca.cmd')
  expect(normal).not.toHaveProperty('ORCA_AGY_UNAVAILABLE')
  expect(await pinAgyCommand('agy', 'posix', data, undefined, normal)).toBe('agy')
  await select('A')
  await expect(pinAgyCommand('agy -p hello', 'powershell', data, undefined, env)).rejects.toThrow(
    'native Orca launcher'
  )
})

it('checks the executable and login slot of a bound structured launch', async () => {
  const path = await select('A')
  await select('B')
  const file = join(data, process.platform === 'win32' ? 'agy.exe' : 'agy')
  await writeFile(file, 'fixture', { mode: 0o700 })
  const launch = (command = 'agy') =>
    resolveAcpLaunchInvocation(
      ANTIGRAVITY_LAUNCH_SPEC,
      { variable: 'GEMINI_HOME', path },
      {
        dataDirectory: data,
        resolveEnvironment: async () => ({ PATH: data }),
        inheritedEnv: {},
        resolveCommandSettings: () => ({ agentCmdOverrides: { antigravity: command } })
      }
    )
  await expect(launch('agy --')).rejects.toThrow('prefix')
  vi.mocked(capabilities.probeAgyIsolationCapability).mockResolvedValueOnce({
    status: 'unsupported-version',
    version: '1.5.15'
  })
  await expect(launch()).rejects.toThrow('unsupported-version')
  if (process.platform === 'win32') {
    await expect(launch()).rejects.toThrow('cannot intercept')
    return
  }
  const worker = await launch()
  const cli = join(data, 'orca')
  await writeFile(cli, '#!/bin/sh\nprintf "%s " "$@" "$ORCA_AGY_PIN"\n', { mode: 0o700 })
  const nested = (command: string) =>
    runProcess({
      program: join(worker.env.PATH.split(':')[0]!, 'agy'),
      args: ['-p', 'hello'],
      cwd: data,
      env: { ...worker.env, ORCA_CLI_COMMAND: command },
      timeoutMs: 10000
    })
  expect((await nested('')).code).not.toBe(0)
  expect((await nested(cli)).stdout.trim()).toBe('__agy-profile current -p hello id:A')
  expect(worker.command).toBe('/bin/agy')
  expect(worker.env).toMatchObject({
    ORCA_AGY_PIN: 'id:A',
    AGY_UNIFIED_LOGIN: 'false',
    GEMINI_HOME: path
  })
  const token = join(path, 'antigravity-cli', 'antigravity-oauth-token-unified')
  await writeFile(token, '{}')
  await writeFile(`${token}-session`, '')
  await expect(launch()).rejects.toThrow('Update agy')
})

it.skipIf(process.platform === 'win32')(
  'blocks bare agy when a managed launcher is unavailable',
  async () => {
    await writeFile(join(data, 'agy'), '#!/bin/sh\necho sentinel\n', { mode: 0o700 })
    const result = await runProcess({
      program: 'bash',
      args: ['--norc', '-c', `${POSIX_AGY_FUNCTION}\nagy`],
      cwd: data,
      env: { PATH: `${data}:${process.env.PATH}`, ORCA_AGY_UNAVAILABLE: '1' },
      timeoutMs: 10000
    })
    expect(result.code).toBe(1)
    expect(result.stdout).toBe('')
    expect(result.stderr).toContain('native Orca launcher')
  }
)

it.skipIf(process.platform === 'win32')(
  'skips batch fallbacks and pipes literal input to native agy in PowerShell',
  async ({ skip }) => {
    for (const name of ['agy.cmd', 'agy.bat', 'agy.exe']) {
      await writeFile(
        join(data, name),
        name === 'agy.exe' ? '#!/bin/sh\necho "$1"\ncat\nexit 42\n' : '#!/bin/sh\necho sentinel\n',
        { mode: 0o700 }
      )
    }
    const script = `${getPowerShellEscapeNativeArgsFunction()}
${POWERSHELL_AGY_FUNCTION}
function Get-Command {
  Microsoft.PowerShell.Core\\Get-Command ./agy.cmd, ./agy.bat, ./agy.exe -CommandType Application
}
'pipeline' | __OrcaRunAgy default 'a&whoami'
if ($LASTEXITCODE -ne 42) { exit 2 }
$env:ORCA_AGY_UNAVAILABLE='1'
try { __OrcaRunAgy current; exit 3 } catch { exit 0 }`
    const result = await runProcess({
      program: 'pwsh',
      args: ['-NoProfile', '-Command', script],
      cwd: data,
      env: { HOME: data, PATH: process.env.PATH, ORCA_AGY_USER_DATA: data },
      timeoutMs: 10000
    }).catch((error: unknown) => {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
        return skip()
      }
      throw error
    })
    expect(result.code, result.stderr).toBe(0)
    expect(result.stdout.trim(), result.stderr).toBe('a&whoami\npipeline')
  }
)

it('refuses managed Windows workers without native interception', async () => {
  await expect(
    pinAgyWorkerPath({ ORCA_CLI_COMMAND: process.execPath }, 'agy.exe', 'win32')
  ).rejects.toThrow('cannot intercept agy.exe')
})

it.skipIf(process.platform === 'win32')(
  'refuses missing, non-executable and batch worker launchers',
  async () => {
    await select('A')
    const batch = join(data, 'orca.cmd')
    await writeFile(batch, '', { mode: 0o700 })
    const file = join(data, 'orca')
    await writeFile(file, '', { mode: 0o600 })
    for (const launcher of [undefined, batch, file, data, join(data, 'missing')]) {
      await expect(
        resolveAgyProfileLaunch(data, 'id:A', [], { ORCA_AGY_LAUNCHER: launcher })
      ).rejects.toThrow('executable Orca launcher')
    }
  }
)

it.skipIf(process.platform === 'win32')(
  'honors a headless worker pin across selection changes',
  async () => {
    vi.spyOn(routing, 'agyProfileRoutingEnabled').mockReturnValue(true)
    vi.spyOn(paths, 'getProfileUserDataPath').mockReturnValue(data)
    const a = await select('A')
    await select('B')
    const run = (pin: string) =>
      headless.managedAgyHeadlessLaunch(process.execPath, [], {
        ORCA_AGY_PIN: pin,
        ORCA_AGY_LAUNCHER: process.execPath
      })
    expect((await run('id:A'))?.env.GEMINI_HOME).toBe(a)
    expect((await run('default'))?.env.ORCA_AGY_PIN).toBe('default')
    await profileAccounts(data).select(null)
    expect((await run('id:A'))?.env.GEMINI_HOME).toBe(a)
  }
)

it('leaves native Windows shell launches on the system installation', async () => {
  vi.stubGlobal('navigator', { userAgent: 'Windows NT 10.0' })
  try {
    const env: NodeJS.ProcessEnv = {}
    await installAgyLauncher(env, data, null)
    expect(env).toEqual({})
  } finally {
    vi.unstubAllGlobals()
  }
})
