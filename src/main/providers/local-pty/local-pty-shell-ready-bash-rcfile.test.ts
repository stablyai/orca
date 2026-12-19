/** WSL bash wrapper readiness: one marker per pane, and one even when a profile execs another shell (#62268). */
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { getBashShellReadyRcfileContent } from './local-pty-shell-ready-bash-rcfile'
import { getShellLaunchConfig } from './local-pty-shell-ready'

const MARKER = '\x1b]777;orca-shell-ready\x07'
const BASHES = ['bash', '/bin/bash'].filter(
  (bash) => process.platform !== 'win32' && spawnSync(bash, ['--version']).status === 0
)
// Vitest needs a row to register the skipped suite.
const BASH_CASES = BASHES.length === 0 ? ['bash'] : BASHES

const markerCount = (output: string): number => output.split(MARKER).length - 1
// The guard arms only for startup files that mention exec; a redirection-only exec arms it harmlessly.
const ARM_GUARD = 'exec 9>/dev/null\n'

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
    const rcfile = join(home, 'rcfile')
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

  function stubShell(): string {
    const zsh = join(home, 'zsh')
    // Stands in for a login zsh: announce, then run the line the host typed.
    writeFileSync(zsh, '#!/bin/sh\necho ZSH-STARTED\nread line\necho "RAN:$line"\n')
    chmodSync(zsh, 0o755)
    return zsh
  }

  it('marks readiness right before a WSL profile execs another shell', () => {
    const zsh = stubShell()
    const output = run(`[ -x "${zsh}" ] && exec "${zsh}"\n`, 'claude\n', {
      WSL_DISTRO_NAME: 'Ubuntu'
    })
    expect(markerCount(output)).toBe(1)
    expect(output.indexOf(MARKER)).toBeLessThan(output.indexOf('ZSH-STARTED'))
    expect(output).toContain('RAN:claude')
  })

  it('runs the system bashrc once when bash starts with PS1 empty', () => {
    writeFileSync(join(home, 'system-bashrc'), 'echo SYSTEM-RC-RAN\nPS1="fancy> "\n')
    writeFileSync(join(home, 'etc-profile'), '[ -n "${PS1-}" ] && . "$HOME/system-bashrc"\n')
    const output = run(
      'case "$PS1" in "") echo PS1-EMPTY;; *) echo PS1-SET;; esac\n',
      'exit 0\n',
      { PS1: '' },
      '.bash_profile',
      (rc) => rc.replaceAll('/etc/profile', join(home, 'etc-profile'))
    )
    expect(output.split('SYSTEM-RC-RAN').length - 1).toBe(1)
    expect(output).toContain('PS1-SET')
  })

  it('passes an empty PS1 so a wrapped pane skips the automatic system bashrc', () => {
    const previousUserDataPath = process.env.ORCA_USER_DATA_PATH
    process.env.ORCA_USER_DATA_PATH = home
    try {
      const config = getShellLaunchConfig('/bin/bash', ['ready'])
      expect(config.args?.[0]).toBe('--rcfile')
      expect(config.env.PS1).toBe('')
    } finally {
      if (previousUserDataPath === undefined) {
        delete process.env.ORCA_USER_DATA_PATH
      } else {
        process.env.ORCA_USER_DATA_PATH = previousUserDataPath
      }
    }
  })

  it('marks readiness once at the first prompt, not at every prompt', () => {
    const output = run('', 'true\ntrue\nexit 0\n', { WSL_DISTRO_NAME: 'Ubuntu' })
    expect(markerCount(output)).toBe(1)
    // The guard is gone before the command-lifecycle trap arms, so commands still get their C mark.
    expect(output).toContain('\x1b]133;C\x07')
  })

  it('keeps waiting for the prompt when a profile exec only redirects', () => {
    const output = run('exec 3>/dev/null\nexec 4</dev/null\necho PROFILE-DONE\n', 'exit 0\n', {
      WSL_DISTRO_NAME: 'Ubuntu'
    })
    expect(markerCount(output)).toBe(1)
    expect(output.indexOf(MARKER)).toBeGreaterThan(output.indexOf('PROFILE-DONE'))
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

  it.each([
    ['set -T', 'FT-ON'],
    ['set -BT', 'FT-ON'],
    ['set -o functrace', 'FT-ON'],
    ['set -T\nset +T', 'FT-OFF'],
    ['set -- TERM', 'FT-OFF'],
    ['set -- a-b TERM', 'FT-OFF'],
    ['shopt -so functrace', 'FT-ON'],
    ['shopt -so functrace\nshopt -uo functrace', 'FT-OFF'],
    ['set -B -- -T', 'FT-OFF'],
    ['set x -T', 'FT-OFF']
  ])('leaves functrace as the profile set it: %j', (profileLine, expected) => {
    const output = run(
      `${ARM_GUARD}${profileLine}\n`,
      'case $- in *T*) echo FT-ON;; *) echo FT-OFF;; esac\nexit 0\n',
      { WSL_DISTRO_NAME: 'Ubuntu' }
    )
    expect(output).toContain(expected)
  })

  it.each(['command exec', 'builtin exec', 'command builtin exec'])(
    'marks readiness before %s replaces bash',
    (prefix) => {
      const zsh = stubShell()
      const output = run(`${prefix} "${zsh}"\n`, 'claude\n', { WSL_DISTRO_NAME: 'Ubuntu' })
      expect(markerCount(output)).toBe(1)
      expect(output.indexOf(MARKER)).toBeLessThan(output.indexOf('ZSH-STARTED'))
      expect(output).toContain('RAN:claude')
    }
  )

  it('waits for the prompt after a multi-digit fd redirect exec', () => {
    const output = run(`exec 200>"$HOME/fd.log"\necho PROFILE-DONE\n`, 'exit 0\n', {
      WSL_DISTRO_NAME: 'Ubuntu'
    })
    expect(markerCount(output)).toBe(1)
    expect(output.indexOf(MARKER)).toBeGreaterThan(output.indexOf('PROFILE-DONE'))
  })

  it('keeps running a profile and session that turn on extdebug', () => {
    const output = run(
      `${ARM_GUARD}shopt -s extdebug\necho PROFILE-DONE\n`,
      'echo TYPED-RAN\nexit 0\n',
      {
        WSL_DISTRO_NAME: 'Ubuntu'
      }
    )
    expect(output).toContain('PROFILE-DONE')
    expect(output).toContain('TYPED-RAN')
    expect(markerCount(output)).toBe(1)
  })

  it('survives a profile tool that chains the previous DEBUG trap by its first word', () => {
    const profile = [
      ARM_GUARD,
      `__prev=$(trap -p DEBUG | cut -d' ' -f3)`,
      `__prev=\${__prev//\\'/}`,
      '__tool_hook() { :; }',
      'trap "$__prev; __tool_hook" DEBUG',
      'echo PROFILE-DONE'
    ].join('\n')
    const output = run(`${profile}\n`, 'echo TYPED-RAN\nexit 0\n', { WSL_DISTRO_NAME: 'Ubuntu' })
    expect(output).toContain('PROFILE-DONE')
    expect(output).toContain('TYPED-RAN')
    expect(output).not.toMatch(/command not found|syntax error|debug trap/)
    expect(markerCount(output)).toBe(1)
  })

  it('keeps $_ for profile lines that reuse the previous argument', () => {
    writeFileSync(join(home, '.bash_aliases'), 'echo ALIASES-SOURCED\n')
    const profile = [
      ARM_GUARD,
      'test -f "$HOME/.bash_aliases" && . "$_"',
      'mkdir -p "$HOME/made" && cd "$_" && echo "CD-INTO:$PWD"'
    ].join('\n')
    const output = run(`${profile}\n`, 'exit 0\n', { WSL_DISTRO_NAME: 'Ubuntu' })
    expect(output).toContain('ALIASES-SOURCED')
    expect(output).toMatch(/CD-INTO:.*\/made/)
    expect(output).not.toContain('__orca_exec_ready_guard')
    expect(markerCount(output)).toBe(1)
  })

  it('runs a WSL profile without exec with no DEBUG trap or functrace and one marker', () => {
    writeFileSync(join(home, '.bashrc'), 'alias ll="ls -l" # executed for interactive shells\n')
    const profile = [
      '. "$HOME/.bashrc"',
      'trap -p DEBUG',
      'case $- in *T*) echo PROFILE-FT-ON;; *) echo PROFILE-FT-OFF;; esac'
    ].join('\n')
    // Host /etc startup files may mention exec; keep this pane's scan to the test's own files.
    const output = run(
      `${profile}\n`,
      'exit 0\n',
      { WSL_DISTRO_NAME: 'Ubuntu' },
      '.bash_profile',
      (rc) => rc.replaceAll('/etc/profile', join(home, 'etc-profile'))
    )
    expect(output).toContain('PROFILE-FT-OFF')
    expect(output).not.toContain('__orca_exec_ready_guard')
    expect(markerCount(output)).toBe(1)
  })

  it('marks readiness before an exec in ~/.profile when there is no ~/.bash_profile', () => {
    const zsh = stubShell()
    const output = run(`exec "${zsh}"\n`, 'claude\n', { WSL_DISTRO_NAME: 'Ubuntu' }, '.profile')
    expect(markerCount(output)).toBe(1)
    expect(output.indexOf(MARKER)).toBeLessThan(output.indexOf('ZSH-STARTED'))
    expect(output).toContain('RAN:claude')
  })

  it('marks readiness before an exec in ~/.profile that ~/.bash_profile sources', () => {
    const zsh = stubShell()
    writeFileSync(join(home, '.profile'), `exec "${zsh}"\n`)
    const output = run('. "$HOME/.profile"\n', 'claude\n', { WSL_DISTRO_NAME: 'Ubuntu' })
    expect(markerCount(output)).toBe(1)
    expect(output.indexOf(MARKER)).toBeLessThan(output.indexOf('ZSH-STARTED'))
    expect(output).toContain('RAN:claude')
  })

  it('marks readiness before an exec in an /etc/profile.d script', () => {
    const zsh = stubShell()
    const profileD = join(home, 'profile.d')
    mkdirSync(profileD)
    writeFileSync(join(profileD, 'shell.sh'), `exec "${zsh}"\n`)
    // Stands in for /etc/profile, which sources profile.d; the scan reads the real path, so point it here.
    const profile = `for f in "${profileD}"/*.sh; do . "$f"; done\n`
    const output = run(profile, 'claude\n', { WSL_DISTRO_NAME: 'Ubuntu' }, '.bash_profile', (rc) =>
      rc.replaceAll('/etc/profile.d/', `${profileD}/`)
    )
    expect(markerCount(output)).toBe(1)
    expect(output.indexOf(MARKER)).toBeLessThan(output.indexOf('ZSH-STARTED'))
    expect(output).toContain('RAN:claude')
  })

  it('leaves non-WSL bash panes without the exec guard', () => {
    const zsh = stubShell()
    const output = run(`exec "${zsh}"\n`, 'claude\n')
    expect(markerCount(output)).toBe(0)
  })
})
