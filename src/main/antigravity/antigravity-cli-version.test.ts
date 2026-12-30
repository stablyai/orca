import { expect, it, onTestFinished, vi } from 'vitest'
import { runProcess } from '@orca/process-host'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { POSIX_AGY_FUNCTION } from '#shared/shell/launch/agents/agy-shell-function'
import { routeTerminalAgy } from './profiles/agy-terminal-launch'
import { parseAntigravityCliVersion } from './antigravity-cli-version'

it('keeps a wrapper and its update notice from masking an older installed agy', () => {
  const banner = 'Vendor 8.1.3\nagy 2.0.0 is now available'
  expect(parseAntigravityCliVersion(banner, 'agy 1.5.4\r\n')).toBe('1.5.4')
})

const posix = it.skipIf(process.platform === 'win32')
vi.mock('./profiles/agy-terminal-profile', () => ({
  terminalProfile: async () => ({ key: 'a', revision: 1, appData: 'private' })
}))
vi.mock('./accounts/agy-account-selection', () => ({
  AGY_HOST_SELECTION: { atLaunch: async () => 'a' }
}))

async function fixture() {
  const home = await mkdtemp(join(tmpdir(), 'agy-version-'))
  onTestFinished(() => rm(home, { recursive: true, force: true }))
  const bin = join(home, '.local', 'bin')
  await mkdir(bin, { recursive: true })
  const put = (name: string, body: string) =>
    writeFile(join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o700 })
  const route = async (command: string) => {
    const options = { command }
    await routeTerminalAgy(options, { PATH: bin }, 'antigravity')
    return options.command
  }
  vi.stubEnv('HOME', home)
  onTestFinished(() => {
    vi.unstubAllEnvs()
  })
  return { bin, put, route }
}

posix('an alias adding flags still asks Orca for the selected account', async () => {
  const { bin, put } = await fixture()
  await put('agy', 'exit 1')
  const result = await runProcess({
    program: '/bin/bash',
    args: [
      '--noprofile',
      '--norc',
      '-O',
      'expand_aliases',
      '-c',
      `
    alias agy='agy --extra'
    ORCA_AGY_LAUNCHER=launch
    launch() { echo "$@" >&2; return 19; }
    ${POSIX_AGY_FUNCTION}
    agy --resume abc
  `
    ],
    env: { PATH: bin }
  })
  expect(result.stderr.trim()).toBe('__agy-profile --extra --resume abc')
  expect(result.code).toBe(19)
})

posix('routes user paths and a forwarding wrapper and warns on an opaque command', async () => {
  const { put, route } = await fixture()
  await put('agy', 'test "$1" = --version && echo "agy 1.6.5"')
  await put('mywrap', 'exec "$@"')
  for (const command of ['~/.local/bin/agy', '$HOME/.local/bin/agy', 'mywrap agy', 'cd sub; agy']) {
    expect(await route(`${command} --resume abc`)).toMatch(
      /--app_data_dir .*private.* --resume abc$/
    )
  }
  expect(await route("bash -lc 'agy --continue'")).toContain('computer’s own login')
})

posix('an old agy can update and show its version and help without a saved login', async () => {
  const { put, route } = await fixture()
  await put('agy', 'echo "agy 1.5.15"')
  for (const arg of ['update', '--version', '--help', 'help', '-h']) {
    expect(await route(`agy ${arg}`)).toBe(`agy ${arg}`)
  }
  await expect(route('agy -p update')).rejects.toThrow('Update agy')
})
