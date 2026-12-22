import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  __resetShellStartupEnvCache,
  readBashStartupEnvVar,
  readShellStartupEnvVar
} from './shell-startup-env'
import { readShellStartupEnvVarsAsync } from './shell-startup-env-async'

let home: string | undefined

afterEach(() => {
  if (home) {
    rmSync(home, { recursive: true, force: true })
  }
  __resetShellStartupEnvCache()
})

describe('readBashStartupEnvVar', () => {
  it('keeps unset and explicit-empty defaults separate across cached reads', () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-shell-startup-env-'))
    home = dir
    writeFileSync(join(dir, '.bash_profile'), 'export CODEX_HOME="${CODEX_HOME-/custom}"\n')
    expect(readBashStartupEnvVar('CODEX_HOME', dir, '')).toBe('')
    expect(readBashStartupEnvVar('CODEX_HOME', dir)).toBe('/custom')
    __resetShellStartupEnvCache()
    expect(readBashStartupEnvVar('CODEX_HOME', dir)).toBe('/custom')
    expect(readBashStartupEnvVar('CODEX_HOME', dir, '')).toBe('')
    __resetShellStartupEnvCache()
    writeFileSync(
      join(dir, '.bash_profile'),
      'unset CODEX_HOME\nexport CODEX_HOME="${CODEX_HOME-/custom}"\n'
    )
    expect(readBashStartupEnvVar('CODEX_HOME', dir, '/inherited')).toBe('/custom')
  })

  it.skipIf(process.platform === 'win32')(
    'reads only the first available Bash login file in both readers',
    async () => {
      const dir = mkdtempSync(join(tmpdir(), 'orca-shell-startup-env-'))
      home = dir
      writeFileSync(join(dir, '.bash_profile'), '')
      writeFileSync(join(dir, '.bash_login'), 'export CODEX_HOME=/unused-login\n')
      writeFileSync(join(dir, '.profile'), 'export CODEX_HOME=/unused-profile\n')
      expect(readBashStartupEnvVar('CODEX_HOME', dir, '/inherited')).toBe('/inherited')
      expect(
        await readShellStartupEnvVarsAsync(['CODEX_HOME'], dir, '/bin/bash', undefined)
      ).toEqual({})
      expect(
        await readShellStartupEnvVarsAsync(['CODEX_HOME'], dir, '/bin/bash', undefined, {
          collectCandidates: true
        })
      ).toEqual({ CODEX_HOME: ['/unused-login', '/unused-profile'] })
      rmSync(join(dir, '.bash_profile'))
      __resetShellStartupEnvCache()
      expect(readBashStartupEnvVar('CODEX_HOME', dir)).toBe('/unused-login')
      expect(
        await readShellStartupEnvVarsAsync(['CODEX_HOME'], dir, '/bin/bash', undefined)
      ).toEqual({ CODEX_HOME: ['/unused-login'] })
    }
  )

  it('joins adjacent quoted and bare parts and reads self-default words, as the shell does', () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-shell-startup-env-'))
    home = dir
    const values = [
      '"$HOME/.config"',
      '"$HOME"/.config',
      '"$HOME"/".config"',
      `"$HOME"'/.config'`,
      '$HOME/".config"',
      '~/".config"',
      '"${XDG_CONFIG_HOME:-$HOME/.config}"',
      '${XDG_CONFIG_HOME:-$HOME/.config}',
      '${XDG_CONFIG_HOME:="$HOME/.config"}'
    ]
    const resolved = values.map((value) => {
      __resetShellStartupEnvCache()
      writeFileSync(join(dir, '.bash_profile'), `export XDG_CONFIG_HOME=${value}\n`)
      return readBashStartupEnvVar('XDG_CONFIG_HOME', dir)
    })
    expect(resolved).toEqual(values.map(() => `${dir}/.config`))
  })

  it('ends the value at an unquoted semicolon or the next name, as the shell does', () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-shell-startup-env-'))
    home = dir
    const lines = [
      'export CODEX_HOME="$HOME/.codex-work";',
      'export CODEX_HOME=$HOME/.codex-work EDITOR=vim',
      'export CODEX_HOME=~/.codex-work; export EDITOR=vim'
    ]
    const resolved = lines.map((line) => {
      __resetShellStartupEnvCache()
      writeFileSync(join(dir, '.bash_profile'), `${line}\n`)
      return readBashStartupEnvVar('CODEX_HOME', dir)
    })
    expect(resolved).toEqual(lines.map(() => `${dir}/.codex-work`))
  })
})

describe('readShellStartupEnvVar', () => {
  it.skipIf(process.platform === 'win32')(
    'restores the home startup directory after unset ZDOTDIR and propagates env clears',
    async () => {
      const dir = mkdtempSync(join(tmpdir(), 'orca-shell-startup-env-'))
      home = dir
      writeFileSync(
        join(dir, '.zshenv'),
        'ZDOTDIR=/unused\nunset ZDOTDIR\nexport CODEX_HOME=/old\n'
      )
      writeFileSync(join(dir, '.zshrc'), 'unset CODEX_HOME\n')
      expect(readShellStartupEnvVar('CODEX_HOME', dir, '/bin/zsh', undefined)).toBe('')
      expect(
        await readShellStartupEnvVarsAsync(['CODEX_HOME'], dir, '/bin/zsh', undefined)
      ).toEqual({ CODEX_HOME: [''] })
    }
  )

  it.skipIf(process.platform === 'win32')(
    'keeps an earlier startup file assignment over a self-default',
    () => {
      const dir = mkdtempSync(join(tmpdir(), 'orca-shell-startup-env-'))
      home = dir
      writeFileSync(join(dir, '.zshenv'), 'export CODEX_HOME=$HOME/custom\n')
      writeFileSync(join(dir, '.zshrc'), 'export CODEX_HOME="${CODEX_HOME:-$HOME/.codex}"\n')
      expect(readShellStartupEnvVar('CODEX_HOME', dir, '/bin/zsh', undefined)).toBe(`${dir}/custom`)
    }
  )

  it
    .skipIf(process.platform === 'win32')
    .each(['ZDOTDIR="$HOME/.config/zsh"', 'ZDOTDIR="$HOME/.config/zsh";'])(
    'follows a ZDOTDIR that .zshenv sets without export, as zsh does: %s',
    (zshEnvLine) => {
      const dir = mkdtempSync(join(tmpdir(), 'orca-shell-startup-env-'))
      home = dir
      mkdirSync(join(dir, '.config', 'zsh'), { recursive: true })
      writeFileSync(join(dir, '.zshenv'), `${zshEnvLine}\n`)
      writeFileSync(
        join(dir, '.config', 'zsh', '.zshrc'),
        'export CODEX_HOME="$HOME/.codex-work"\n'
      )
      expect(readShellStartupEnvVar('CODEX_HOME', dir, '/bin/zsh', undefined)).toBe(
        `${dir}/.codex-work`
      )
    }
  )

  it.skipIf(process.platform === 'win32')(
    'ignores a .zshenv ZDOTDIR that only prefixes a command, as zsh does',
    () => {
      const dir = mkdtempSync(join(tmpdir(), 'orca-shell-startup-env-'))
      home = dir
      mkdirSync(join(dir, '.config', 'zsh'), { recursive: true })
      writeFileSync(join(dir, '.zshenv'), 'ZDOTDIR="$HOME/.config/zsh" cmd\n')
      writeFileSync(join(dir, '.zshrc'), 'export CODEX_HOME="$HOME/.codex-home"\n')
      writeFileSync(
        join(dir, '.config', 'zsh', '.zshrc'),
        'export CODEX_HOME="$HOME/.codex-work"\n'
      )
      expect(readShellStartupEnvVar('CODEX_HOME', dir, '/bin/zsh', undefined)).toBe(
        `${dir}/.codex-home`
      )
    }
  )
})
