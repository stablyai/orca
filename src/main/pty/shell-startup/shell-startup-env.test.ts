import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { stripInheritedBuildModeEnv } from './build-mode-env'
import {
  __resetShellStartupEnvCache,
  readBashStartupEnvVar,
  readShellStartupEnvVar,
  stripTrailingComment
} from './shell-startup-env'

let home: string | undefined

afterEach(() => {
  if (home) {
    rmSync(home, { recursive: true, force: true })
  }
  __resetShellStartupEnvCache()
})

it('strips Windows aliases of inherited NODE_ENV and preserves distinct POSIX keys', () => {
  const inherited = {
    NODE_ENV: 'development',
    node_env: 'production',
    Node_Env: 'test',
    NODE_OPTIONS: '--enable-source-maps'
  }
  const originalPlatform = process.platform

  try {
    Object.defineProperty(process, 'platform', { value: 'win32' })
    expect(stripInheritedBuildModeEnv(inherited)).toEqual({
      NODE_OPTIONS: '--enable-source-maps'
    })

    Object.defineProperty(process, 'platform', { value: 'linux' })
    expect(stripInheritedBuildModeEnv(inherited)).toEqual({
      node_env: 'production',
      Node_Env: 'test',
      NODE_OPTIONS: '--enable-source-maps'
    })
  } finally {
    Object.defineProperty(process, 'platform', { value: originalPlatform })
  }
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

  it('respects backslash escapes when stripping trailing comments, as the shell does', () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-shell-startup-env-'))
    home = dir
    const cases: Array<[string, string]> = [
      ['export CODEX_HOME="$HOME/a\\" # keep"', `${dir}/a" # keep`],
      ['export CODEX_HOME="$HOME/a\\"b" # trailing comment', `${dir}/a"b`],
      ['export CODEX_HOME=$HOME/foo\\ #bar # trailing comment', `${dir}/foo #bar`],
      ["export CODEX_HOME=$HOME/foo\\'bar # trailing comment", `${dir}/foo'bar`],
      ['export CODEX_HOME="$HOME/a\\\\" # trailing comment', `${dir}/a\\`]
    ]
    for (const [line, expected] of cases) {
      __resetShellStartupEnvCache()
      writeFileSync(join(dir, '.bash_profile'), `${line}\n`)
      expect(readBashStartupEnvVar('CODEX_HOME', dir)).toBe(expected)
    }
  })
})

describe('stripTrailingComment', () => {
  it('handles backslash-escaped quotes, spaces, and backslashes when enabled', () => {
    expect(stripTrailingComment('"a\\" # keep"', { backslashEscapes: true })).toBe('"a\\" # keep"')
    expect(stripTrailingComment('"a\\"b" # comment', { backslashEscapes: true })).toBe('"a\\"b"')
    expect(stripTrailingComment('foo\\ #bar', { backslashEscapes: true })).toBe('foo\\ #bar')
    expect(stripTrailingComment('foo\\ #bar # comment', { backslashEscapes: true })).toBe(
      'foo\\ #bar'
    )
    expect(stripTrailingComment("foo\\'bar # comment", { backslashEscapes: true })).toBe(
      "foo\\'bar"
    )
    expect(stripTrailingComment('"a\\\\" # comment', { backslashEscapes: true })).toBe('"a\\\\"')
    expect(stripTrailingComment('foo\\\\ # comment', { backslashEscapes: true })).toBe('foo\\\\')
    expect(stripTrailingComment("'a\\' # comment", { backslashEscapes: true })).toBe("'a\\'")
  })

  it('keeps backslashes literal by default for PowerShell paths', () => {
    expect(stripTrailingComment('$env:CODEX_HOME = "C:\\Users\\alice\\" # comment')).toBe(
      '$env:CODEX_HOME = "C:\\Users\\alice\\"'
    )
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
