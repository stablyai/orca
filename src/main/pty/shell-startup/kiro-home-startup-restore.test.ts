import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { pinKiroHomeForShellStartup } from '#shared/agent-launch/environment/kiro-home-shell-pin'
import { buildZshStartupHook } from './zsh-startup-wrapper-builder'
import { getLocalZshWrapperSpec } from '../../providers/local-pty/local-pty-shell-ready-wrapper-fileset'

const ZSH = spawnSync('/bin/zsh', ['--version']).status === 0 ? '/bin/zsh' : null

describe.skipIf(ZSH === null)('KIRO_HOME after zsh startup', () => {
  let home: string

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'orca-kiro-home-'))
  })

  afterEach(() => {
    rmSync(home, { recursive: true, force: true })
  })

  function readHome(startup: string): string {
    writeFileSync(join(home, '.zshrc'), startup)
    const wrapper = join(home, 'wrapper')
    spawnSync('mkdir', ['-p', wrapper])
    writeFileSync(join(wrapper, '.zshenv'), buildZshStartupHook(getLocalZshWrapperSpec()))
    const env: Record<string, string> = {
      PATH: process.env.PATH ?? '/usr/bin:/bin',
      HOME: home,
      TERM: 'xterm',
      ZDOTDIR: wrapper,
      ORCA_SHELL_FEATURES: 'overlay,ready'
    }
    pinKiroHomeForShellStartup(env)
    // The wrapper restores overlay env on the first prompt, after ~/.zshrc.
    const result = spawnSync(ZSH!, ['-li'], {
      encoding: 'utf8',
      env,
      input: 'printf %s "$KIRO_HOME"\nexit\n',
      timeout: 5000
    })
    expect(result.error).toBeUndefined()
    expect(result.status).toBe(0)
    const seen = result.stdout.includes(env.KIRO_HOME ?? '') ? env.KIRO_HOME : result.stdout
    return `${seen}\0${env.KIRO_HOME}`
  }

  it('keeps the default home when startup files do not export KIRO_HOME', () => {
    const [seen, pinned] = readHome('').split('\0')
    expect(pinned).toBeTruthy()
    expect(seen).toBe(pinned)
  })

  it('keeps the resolved home when ~/.zshrc exports another KIRO_HOME', () => {
    const [seen, pinned] = readHome('export KIRO_HOME="$HOME/other-kiro"\n').split('\0')
    expect(seen).toBe(pinned)
    expect(seen).not.toBe(join(home, 'other-kiro'))
  })
})
