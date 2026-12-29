/** WSL bash wrapper readiness: one marker per pane, and one even when a profile execs another shell (#62268). */
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { getBashShellReadyRcfileContent } from './local-pty-shell-ready-bash-rcfile'

const MARKER = '\x1b]777;orca-shell-ready\x07'
const BASHES = ['bash', '/bin/bash'].filter(
  (bash) => process.platform !== 'win32' && spawnSync(bash, ['--version']).status === 0
)
// Vitest needs a row to register the skipped suite.
const BASH_CASES = BASHES.length === 0 ? ['bash'] : BASHES

const markerCount = (output: string): number => output.split(MARKER).length - 1

describe.skipIf(BASHES.length === 0).each(BASH_CASES)('bash wrapper ready marker (%s)', (bash) => {
  let home: string

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'orca-bash-ready-'))
  })

  afterEach(() => {
    rmSync(home, { recursive: true, force: true })
  })

  function run(
    profile: string,
    input: string,
    extraEnv: Record<string, string> = {},
    loginFile = '.bash_profile',
    editRcfile: (rcfile: string) => string = (rcfile) => rcfile
  ): string {
    const wrapperRoot = join(home, 'wrappers')
    const rcfile = join(wrapperRoot, 'bash', 'rcfile')
    mkdirSync(join(wrapperRoot, 'bash'), { recursive: true })
    mkdirSync(join(wrapperRoot, 'zsh'), { recursive: true })
    writeFileSync(join(wrapperRoot, 'zsh', '.zshenv'), '')
    writeFileSync(join(home, loginFile), profile)
    writeFileSync(rcfile, editRcfile(getBashShellReadyRcfileContent()))
    const env: Record<string, string> = {
      PATH: process.env.PATH ?? '/usr/bin:/bin',
      HOME: home,
      TERM: 'xterm',
      ORCA_SHELL_FEATURES: 'ready',
      ...extraEnv
    }
    const result = spawnSync(bash, ['--noprofile', '--rcfile', rcfile, '-i'], {
      input,
      encoding: 'utf8',
      env,
      timeout: 5000
    })
    expect(result.error).toBeUndefined()
    return `${result.stdout}${result.stderr}`
  }

  function stubShell(name = 'zsh'): string {
    const shell = join(home, name)
    // Stands in for a login shell: announce, then run the line the host typed.
    writeFileSync(
      shell,
      '#!/bin/sh\necho "STARTED:${ZDOTDIR-}|${ORCA_ORIG_ZDOTDIR-}|${ORCA_SHELL_FEATURES-}|${ORCA_HISTFILE-}|"\nread line\necho "RAN:$line"\n'
    )
    chmodSync(shell, 0o755)
    return shell
  }

  it('marks readiness once at the first prompt, not at every prompt', () => {
    const output = run('', 'true\ntrue\nexit 0\n', { WSL_DISTRO_NAME: 'Ubuntu' })
    expect(markerCount(output)).toBe(1)
    // The guard is gone before the command-lifecycle trap arms, so commands still get their C mark.
    expect(output).toContain('\x1b]133;C\x07')
  })

  it('marks readiness before an exec in a file the profile sources, and restores functrace', () => {
    const zsh = stubShell()
    writeFileSync(join(home, '.bashrc'), `exec "${zsh}"\n`)
    const viaBashrc = run('. "$HOME/.bashrc"\n', 'claude\n', { WSL_DISTRO_NAME: 'Ubuntu' })
    expect(markerCount(viaBashrc)).toBe(1)
    expect(viaBashrc).toContain('RAN:claude')

    writeFileSync(join(home, '.bashrc'), '')
    const plain = run('', 'case $- in *T*) echo FT-ON;; *) echo FT-OFF;; esac\nexit 0\n', {
      WSL_DISTRO_NAME: 'Ubuntu'
    })
    expect(plain).toContain('FT-OFF')
  })

  it('hands only an exec to zsh to the zsh wrapper, and asks for one ready marker', () => {
    const wrapper = join(home, 'wrappers', 'zsh')
    const zsh = stubShell()
    // zsh must not adopt bash's history file: it would trim it to its own SAVEHIST.
    expect(run(`exec "${zsh}"\n`, 'claude\n', { ORCA_HISTFILE: join(home, 'hist') })).toContain(
      `STARTED:${wrapper}||overlay,markers,ready||`
    )
    // The exec guard already marked this one.
    const wsl = run(`exec "${zsh}"\n`, 'claude\n', { WSL_DISTRO_NAME: 'Ubuntu' })
    expect(markerCount(wsl)).toBe(1)
    expect(wsl).toContain(`STARTED:${wrapper}||overlay,markers||`)

    // A default set by a sourced file is the user's ZDOTDIR.
    writeFileSync(join(home, 'env.sh'), 'export ZDOTDIR="${ZDOTDIR:-$HOME/zd}"\n')
    expect(run('. "$HOME/env.sh"\nexec -a zsh -l $SHELL\n', 'claude\n', { SHELL: zsh })).toContain(
      `STARTED:${wrapper}|${join(home, 'zd')}|overlay,markers,ready||`
    )

    // fish or tmux never consumes the handoff, so it would keep these variables for its whole session.
    expect(run(`exec "${stubShell('tmux')}"\nexec zsh\n`, 'claude\n')).toContain('STARTED:||||')
    // zsh -f reads no .zshenv, so the wrapper could not take them back either.
    expect(run(`exec "${zsh}" -f\n`, 'claude\n')).toContain('STARTED:||||')
    // An exec that fails gives back the user's ZDOTDIR and bash's history file.
    expect(
      run(
        'shopt -s execfail\nexec /nonexistent/zsh\n',
        'echo "BACK:$ZDOTDIR|${ORCA_ORIG_ZDOTDIR-}|${ORCA_SHELL_FEATURES-}|${ORCA_HISTFILE-}|"\nexit 0\n',
        { ZDOTDIR: home, ORCA_HISTFILE: join(home, 'hist') }
      )
    ).toContain(`BACK:${home}|||${join(home, 'hist')}|`)
  })

  it('keeps the login store bound to the pinned home across profile and command overrides', () => {
    const codex = join(home, 'codex')
    writeFileSync(codex, '#!/bin/sh\n[ "$1" = --help ] || echo "ARGS:$*:"\n')
    chmodSync(codex, 0o755)
    const profile = `PATH="${home}:$PATH"\nexport HOME=/changed\n`
    const input = 'codex resume abc\nexit 0\n'
    const own = { ORCA_CODEX_HOME: join(home, '.codex'), ORCA_CODEX_FILE_AUTH: '0' }
    expect(run(profile, input, own)).toContain('ARGS:resume abc:')

    const account = {
      ORCA_CODEX_HOME: join(home, 'my logins', '.codex'),
      ORCA_CODEX_FILE_AUTH: '1'
    }
    const output = run(
      profile,
      'HOME=/later codex resume abc\n' +
        'CODEX_HOME="$ORCA_CODEX_HOME//" codex resume def\n' +
        'ORCA_CODEX_HOME="$CODEX_HOME///" codex resume ghi\n' +
        'CODEX_HOME=/other codex login\nunset CODEX_HOME\ncodex logout\nexit 0\n',
      account
    )
    expect(output).toContain('ARGS:-c cli_auth_credentials_store=file resume abc:')
    expect(output).toContain('ARGS:-c cli_auth_credentials_store=file resume def:')
    expect(output).toContain('ARGS:-c cli_auth_credentials_store=file resume ghi:')
    expect(output).toContain('ARGS:login:')
    expect(output).toContain('ARGS:logout:')
    // Git Bash supports lowercase locals, unlike macOS system Bash.
    if (process.platform === 'linux') {
      const gitBash = run(profile, 'CODEX_HOME=/c/logins/a/ codex resume abc\nexit 0\n', {
        ORCA_CODEX_HOME: 'C:\\Logins\\A',
        MSYSTEM: 'MINGW64'
      })
      expect(gitBash).toContain('ARGS:-c cli_auth_credentials_store=file resume abc:')
    }
  })
})
