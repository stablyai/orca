import { runProcess } from '@orca/process-host'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { getPowerShellEscapeNativeArgsFunction } from '../../../shared/shell/launch/powershell-native-argument'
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
  await writeAntigravityHostPointer(data, profileDir)
  return profileDir
}

beforeEach(async () => {
  data = await mkdtemp(join(tmpdir(), 'agy test $-'))
  vi.spyOn(capabilities, 'probeAgyIsolationCapability').mockResolvedValue({
    status: 'supported',
    binaryPath: '/bin/agy',
    version: '1.5.24',
    supportsUnified: false
  })
})
afterEach(async () => {
  vi.restoreAllMocks()
  await rm(data, { recursive: true, force: true })
})

it('pins direct resumes while fresh nested launches follow the committed selection', async () => {
  const a = await select('A')
  const env = { AGY_ADC_AUTH: 'true', GEMINI_API_KEY: 'secret' }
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
  const nested = await resolveAgyProfileLaunch(data, 'current', ['acp'], worker.env)
  expect(nested.args).toEqual(['acp', '--gemini-dir', a, '--app-data-dir', 'antigravity-cli'])
  expect(worker.env).not.toHaveProperty('AGY_ADC_AUTH')
  expect(worker.env).not.toHaveProperty('GEMINI_API_KEY')
  expect(env).toEqual({ AGY_ADC_AUTH: 'true', GEMINI_API_KEY: 'secret' })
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
})

it.skipIf(process.platform === 'win32')(
  'keeps a System Default worker on its original login',
  async () => {
    await writeAntigravityHostPointer(data, null)
    const command = await pinAgyCommand('agy -p hello', 'posix', data)
    await select('A')
    await writeFile(join(data, 'agy'), '#!/bin/sh\n', { mode: 0o700 })
    const result = await resolveAgyProfileLaunch(data, command.split(' ')[2], ['-p', 'hello'], {
      PATH: data
    })
    expect(result.args).toEqual(['-p', 'hello'])
    expect(result.env).toEqual({ PATH: data, ORCA_AGY_PIN: 'default' })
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
  vi.mocked(capabilities.probeAgyIsolationCapability).mockResolvedValue({
    status: 'unsupported-wrapper'
  })
  await expect(resolveAgyProfileLaunch(data, 'current', [], {})).rejects.toThrow(
    'unsupported-wrapper'
  )
  await writeFile(antigravityHostPointerPath(data), '../bad')
  await expect(resolveAgyProfileLaunch(data, 'current', [], {})).rejects.toThrow('Cannot launch')
})

it('keeps desktop credentials and paths out of SSH and WSL', async () => {
  const host = {
    ORCA_AGY_USER_DATA: data,
    ORCA_AGY_LAUNCHER: 'C:\\orca.exe',
    Gemini_Home: 'C:\\home',
    AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1',
    GEMINI_API_KEY: 'secret',
    TERM: 'xterm'
  }
  const guest = { GEMINI_HOME: '/home/guest/.gemini', AGY_CLI_DISABLE_AUTO_UPDATE: 'true' }
  installAgyLauncher(guest, data, null, true)
  expect(guest).toEqual({ GEMINI_HOME: '/home/guest/.gemini', AGY_CLI_DISABLE_AUTO_UPDATE: 'true' })
  const wsl = { ...host }
  installAgyLauncher(wsl, data, 'C:\\orca.exe', true)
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
      const result = await runProcess({
        program,
        args: [...options, `${init}\nagy acp '${payload}' ''`],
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
        `<__agy-profile><current><acp><${payload}><>`
      )
    }
  )
}
