import { expect, it, onTestFinished, vi } from 'vitest'
import * as processes from '@orca/process-host'
import { selectShellStartupFeatures } from '../pty/shell-startup/shell-startup-features'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { POSIX_AGY_FUNCTION } from '#shared/shell/launch/agents/agy-shell-function'
import { routeTerminalAgy } from './profiles/agy-terminal-launch'
import { parseAntigravityCliVersion, requireSavedAgyVersion } from './antigravity-cli-version'

it('keeps a wrapper and its update notice from masking an older installed agy', () => {
  const banner = 'Vendor 8.1.3\nagy 2.0.0 is now available'
  expect(parseAntigravityCliVersion(banner, 'agy 1.5.4\r\n')).toBe('1.5.4')
})

it.each([
  ['darwin', '1.6.4', '1.6.5'],
  ['linux', '1.5.15', '1.5.16']
] as const)('refuses agy that can read the system login on %s', (platform, older, firstSafe) => {
  expect(() => requireSavedAgyVersion(older, platform)).toThrow(`Update agy to ${firstSafe}`)
  expect(() => requireSavedAgyVersion(firstSafe, platform)).not.toThrow()
})

const posix = it.skipIf(process.platform === 'win32')
vi.mock('./profiles/agy-terminal-profile', () => ({
  terminalProfile: async () => ({ key: 'a', revision: 1, appData: 'private' })
}))

async function fixture() {
  const home = await mkdtemp(join(tmpdir(), 'agy-version-'))
  onTestFinished(() => rm(home, { recursive: true, force: true }))
  const bin = join(home, '.local', 'bin')
  await mkdir(bin, { recursive: true })
  const put = (name: string, body: string) =>
    writeFile(join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o700 })
  const route = async (command: string, agent?: string) => {
    const options = { command }
    await routeTerminalAgy(options, { PATH: bin }, agent)
    return options.command
  }
  vi.stubEnv('HOME', home)
  onTestFinished(() => {
    vi.unstubAllEnvs()
  })
  return { bin, put, route }
}

posix(
  'warns once for a bypassing alias with a saved account and stays quiet on default',
  async () => {
    const { bin, put } = await fixture()
    await put('agy', 'exit 1')
    const shell = async (alias: string, selected: boolean) =>
      processes.runProcess({
        program: '/bin/bash',
        args: [
          '--noprofile',
          '--norc',
          '-O',
          'expand_aliases',
          '-c',
          `
      alias agy='${alias}'
      launch() { echo "$@" >&2; return 19; }
      ${POSIX_AGY_FUNCTION}
      ${POSIX_AGY_FUNCTION}
      agy --resume abc
    `
        ],
        env: { PATH: bin, ORCA_AGY_LAUNCHER: 'launch', ORCA_AGY_SELECTED: selected ? '1' : '' }
      })
    expect((await shell(`${bin}/agy`, false)).stderr).toBe('')
    expect((await shell(`${bin}/agy`, true)).stderr.trim().split('\n')).toEqual([
      expect.stringContaining('computer’s own login')
    ])
    for (const alias of ['agy', 'agy --extra', 'FOO=1 agy']) {
      const result = await shell(alias, true)
      expect(result.stderr.trim()).toBe(
        `__agy-profile ${alias === 'agy --extra' ? '--extra ' : ''}--resume abc`
      )
      expect(result.code).toBe(19)
    }
  }
)

posix('leaves arguments mentioning agy unassigned and unchanged', async () => {
  for (const command of [
    'git commit -m "fix agy login"',
    'rg agy src',
    'ls ~/projects/agy',
    'echo -- agy',
    'true && agy',
    'time agy'
  ]) {
    const options = { command }
    expect(await routeTerminalAgy(options, { PATH: '' })).toBeUndefined()
    expect(options.command).toBe(command)
  }
})

posix('stops a saved launch when its wrapper version check times out', async () => {
  const { route } = await fixture()
  const probe = vi.spyOn(processes, 'runProcess').mockResolvedValueOnce({
    code: null,
    signal: 'SIGTERM',
    timedOut: true,
    stdout: '',
    stderr: ''
  })
  onTestFinished(() => {
    probe.mockRestore()
  })
  await expect(route('mywrap agy -p work', 'antigravity')).rejects.toThrow(
    'could not check the agy version'
  )
})

it('keeps a plain shell free of command markers with the agy launcher installed', () => {
  expect(
    selectShellStartupFeatures({
      shellPath: '/bin/bash',
      env: { ORCA_AGY_LAUNCHER: 'launch', ORCA_CODEX_ISOLATE: '0' },
      hasStartupCommand: false,
      waitsForShellReady: false,
      emitsStartupIdentity: false
    })
  ).toEqual([])
})

posix('routes user paths and a configured forwarding wrapper', async () => {
  const { put, route } = await fixture()
  await put('agy', 'test "$1" = --version && echo "agy 1.6.5"')
  await put('mywrap', 'exec "$@"')
  const command = "bash -lc 'agy --continue'"
  const options = { command }
  expect(await routeTerminalAgy(options, {}, 'antigravity')).toBe('unrouted')
  expect(options.command).toBe(command)
  for (const command of ['~/.local/bin/agy', '$HOME/.local/bin/agy', 'mywrap agy', 'cd sub; agy']) {
    expect(await route(`${command} --resume abc`, 'antigravity')).toMatch(
      /--app_data_dir .*private.* --resume abc$/
    )
  }
})

posix('an old agy can update and show its version and help without a saved login', async () => {
  const { put, route } = await fixture()
  await put('agy', 'echo "agy 1.5.15"')
  for (const arg of ['update', '--version', '--help', 'help', '-h']) {
    expect(await route(`agy ${arg}`)).toBe(`agy ${arg}`)
  }
  await expect(route('agy -p update')).rejects.toThrow('Update agy')
})
