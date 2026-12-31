/** WSL bash wrapper readiness: one marker per pane, and one even when a profile execs another shell (#62268). */
import { chmodSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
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

  it('preserves the profile environment when zsh starts with -l -f', () => {
    const output = run(`exec "${stubShell()}" -l -f\n`, 'claude\n', {
      ZDOTDIR: join(home, 'zd'),
      ORCA_HISTFILE: join(home, 'hist')
    })
    expect(output).toContain(`STARTED:${join(home, 'zd')}|||${join(home, 'hist')}|`)
  })

  it('makes codex read auth.json only from an Orca account home, never from the home of the user', () => {
    const codex = join(home, 'codex')
    writeFileSync(codex, '#!/bin/sh\n[ "$1" = --help ] || echo "ARGS:$*:"\n')
    chmodSync(codex, 0o755)
    const resumeIn = (codexHome: string): string =>
      run(`PATH="${home}:$PATH"\n`, 'codex resume abc\nexit 0\n', { ORCA_CODEX_HOME: codexHome })

    expect(resumeIn(join(home, '.codex'))).toContain('ARGS:resume abc:')
    const forced = 'ARGS:-c cli_auth_credentials_store=file resume abc:'
    // An accounts folder behind a symlink is stored under its resolved name.
    const account = join(home, 'my logins', 'a1', 'home')
    mkdirSync(account, { recursive: true })
    expect(resumeIn(account)).toContain('ARGS:resume abc:')
    writeFileSync(join(account, '.orca-managed-home'), 'a1\n')
    expect(resumeIn(account)).toContain(forced)
    renameSync(join(account, '.orca-managed-home'), join(account, '.orca-managed-home-linked'))
    expect(resumeIn(account)).toContain(forced)
  })
})
