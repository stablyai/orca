/** WSL bash wrapper readiness: one marker per pane, and one even when a profile execs another shell (#62268). */
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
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

  it('marks readiness once at the first prompt, not at every prompt', () => {
    const output = run('', 'true\ntrue\nexit 0\n', { WSL_DISTRO_NAME: 'Ubuntu' })
    expect(markerCount(output)).toBe(1)
    // The guard is gone before the command-lifecycle trap arms, so commands still get their C mark.
    expect(output).toContain('\x1b]133;C\x07')
  })

  it('keeps $_ pointing at the previous command argument', () => {
    const output = run(
      '',
      'mkdir -p "$HOME/new-feature"\ncd $_\npwd\ntouch notes.txt\ncp notes.txt $_.bak\nls notes.txt.bak\nexit 0\n'
    )

    expect(output).toContain(join(home, 'new-feature'))
    expect(output).toContain('notes.txt.bak')
    expect(output).not.toContain('__orca_osc133_preexec')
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
})
