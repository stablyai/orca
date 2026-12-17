import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  __resetShellStartupEnvCache,
  readBashStartupEnvVar,
  readShellStartupEnvVar
} from './shell-startup-env'

let home: string | undefined

afterEach(() => {
  if (home) {
    rmSync(home, { recursive: true, force: true })
  }
  __resetShellStartupEnvCache()
})

describe('readBashStartupEnvVar', () => {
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
})

describe('readShellStartupEnvVar', () => {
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

  it.skipIf(process.platform === 'win32')(
    'follows a ZDOTDIR that .zshenv sets without export, as zsh does',
    () => {
      const dir = mkdtempSync(join(tmpdir(), 'orca-shell-startup-env-'))
      home = dir
      mkdirSync(join(dir, '.config', 'zsh'), { recursive: true })
      writeFileSync(join(dir, '.zshenv'), 'ZDOTDIR="$HOME/.config/zsh"\n')
      writeFileSync(
        join(dir, '.config', 'zsh', '.zshrc'),
        'export CODEX_HOME="$HOME/.codex-work"\n'
      )
      expect(readShellStartupEnvVar('CODEX_HOME', dir, '/bin/zsh', undefined)).toBe(
        `${dir}/.codex-work`
      )
    }
  )
})
