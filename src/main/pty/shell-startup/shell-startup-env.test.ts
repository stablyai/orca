import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { __resetShellStartupEnvCache, readBashStartupEnvVar } from './shell-startup-env'

let home: string | undefined

afterEach(() => {
  if (home) {
    rmSync(home, { recursive: true, force: true })
  }
  __resetShellStartupEnvCache()
})

describe('readBashStartupEnvVar', () => {
  it('joins adjacent quoted and bare parts into one word, as the shell does', () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-shell-startup-env-'))
    home = dir
    const values = [
      '"$HOME/.config"',
      '"$HOME"/.config',
      '"$HOME"/".config"',
      `"$HOME"'/.config'`,
      '$HOME/".config"',
      '~/".config"'
    ]
    const resolved = values.map((value) => {
      __resetShellStartupEnvCache()
      writeFileSync(join(dir, '.bash_profile'), `export XDG_CONFIG_HOME=${value}\n`)
      return readBashStartupEnvVar('XDG_CONFIG_HOME', dir)
    })
    expect(resolved).toEqual(values.map(() => `${dir}/.config`))
  })

  it('keeps a tilde inside double quotes literal, as the shell does', () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-shell-startup-env-'))
    home = dir
    writeFileSync(join(dir, '.bash_profile'), 'export XDG_CONFIG_HOME="~/.config"\n')
    expect(readBashStartupEnvVar('XDG_CONFIG_HOME', dir)).toBe('~/.config')
  })
})
