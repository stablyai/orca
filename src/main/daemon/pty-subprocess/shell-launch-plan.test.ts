import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createClientUnixShellLaunch } from './shell-launch-plan'

let userData: string

beforeEach(() => {
  userData = mkdtempSync(join(tmpdir(), 'client-shell-launch-'))
  vi.stubEnv('ORCA_USER_DATA_PATH', userData)
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  rmSync(userData, { recursive: true, force: true })
})

// Hosts that spawn shellOverride + terminalShellArgs verbatim (#55089).
it.skipIf(process.platform === 'win32' || !existsSync('/bin/zsh'))(
  'starts zsh as a login shell through the startup wrapper',
  async () => {
    const launch = await createClientUnixShellLaunch({
      shellOverride: '/bin/zsh',
      env: { ORCA_HISTFILE: '/tmp/pane-history' }
    })

    expect(launch.shellPath).toBe('/bin/zsh')
    expect(launch.shellArgs).toEqual(['-l'])
    expect(launch.env.ORCA_SHELL_FEATURES).toBe('history')
    expect(launch.env.ZDOTDIR?.startsWith(join(userData, 'shell-wrappers'))).toBe(true)
    expect(readFileSync(join(launch.env.ZDOTDIR!, '.zshenv'), 'utf8')).toContain('ZDOTDIR')
  }
)

it.skipIf(process.platform === 'win32' || !existsSync('/bin/zsh'))(
  'hands an inherited ZDOTDIR to the zsh wrapper',
  async () => {
    const userZdotdir = join(userData, 'user-zdotdir')
    mkdirSync(userZdotdir)
    writeFileSync(join(userZdotdir, '.zshrc'), '')
    vi.stubEnv('ZDOTDIR', userZdotdir)

    const launch = await createClientUnixShellLaunch({
      shellOverride: '/bin/zsh',
      env: { ORCA_HISTFILE: '/tmp/pane-history' }
    })

    expect(launch.env.ORCA_ORIG_ZDOTDIR).toBe(userZdotdir)
    expect(launch.env.ZDOTDIR).not.toBe(userZdotdir)
  }
)

it.skipIf(process.platform === 'win32' || !existsSync('/bin/bash'))(
  'passes bash the wrapper rcfile',
  async () => {
    const launch = await createClientUnixShellLaunch({
      shellOverride: '/bin/bash',
      env: { ORCA_CODEX_HOME: '/tmp/codex-home' }
    })

    expect(launch.shellArgs?.[0]).toBe('--rcfile')
    expect(readFileSync(launch.shellArgs![1]!, 'utf8')).toContain('ORCA_SHELL_FEATURES')
  }
)

it.skipIf(process.platform === 'win32')(
  'falls back from a missing shell with the fallback shell args',
  async () => {
    const fallback = await createClientUnixShellLaunch({
      shellOverride: '/nonexistent/fish',
      terminalShellArgs: ['-i'],
      env: {}
    })
    const direct = await createClientUnixShellLaunch({
      shellOverride: fallback.shellPath,
      env: {}
    })

    expect(['/bin/zsh', '/bin/bash', '/bin/sh']).toContain(fallback.shellPath)
    expect(fallback.env.SHELL).toBe(fallback.shellPath)
    expect(fallback.shellArgs).not.toContain('-i')
    expect(fallback.shellArgs).toEqual(direct.shellArgs)
  }
)
