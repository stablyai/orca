import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { stripInheritedBuildModeEnv } from './build-mode-env'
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
      return readBashStartupEnvVar('XDG_CONFIG_HOME', dir, '')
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
      return readBashStartupEnvVar('CODEX_HOME', dir, '')
    })
    expect(resolved).toEqual(lines.map(() => `${dir}/.codex-work`))
  })

  it('ignores assignments in a body that may not run, indented or not', () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-shell-startup-env-'))
    home = dir
    const bodies = [
      'f() {\nCODEX_HOME=/no\n}',
      'function f {\necho }x done\nif true; then :; fi\nCODEX_HOME=/no\n}',
      'if false\nthen\nCODEX_HOME=/no\nfi',
      'if false; then\n:\nelif false; then\nCODEX_HOME=/no\nfi',
      'case x in\ny)\nCODEX_HOME=/no\n;;\nesac',
      'for x in; do\necho done\nCODEX_HOME=/no\ndone',
      'while false\ndo\nCODEX_HOME=/no\ndone </dev/null',
      'false && \\\nCODEX_HOME=/no'
    ]
    const resolved = bodies.map((body) => {
      __resetShellStartupEnvCache()
      const after = 'XDG=~/xdg\nexport CODEX_HOME="${CODEX_HOME:-$XDG/codex}"'
      writeFileSync(join(dir, '.bash_profile'), `${body}\n${after}\n`)
      return readBashStartupEnvVar('CODEX_HOME', dir, '')
    })
    expect(resolved).toEqual(bodies.map(() => `${dir}/xdg/codex`))
  })

  it('expands variables that earlier lines assign, as the shell does', () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-shell-startup-env-'))
    home = dir
    const cases: [string, string][] = [
      ['export XDG="$HOME/.config"\nexport CODEX_HOME="$XDG/codex"', `${dir}/.config/codex`],
      ['XDG=~/.config\nexport CODEX_HOME=${XDG}/codex', `${dir}/.config/codex`],
      ['XDG=~/.config\nexport CODEX_HOME="$XDG"/codex', `${dir}/.config/codex`],
      ['N=2\nexport CODEX_HOME="$HOME"/codex$N', `${dir}/codex2`],
      ['XDG=~/xdg\nexport CODEX_HOME=${XDG:-$HOME/.config}/codex', `${dir}/xdg/codex`],
      ['XDG=~/old\nexport CODEX_HOME=$XDG/codex\nXDG=~/new', `${dir}/old/codex`],
      // Values that can't be read keep the raw text and never fall back to a stale one.
      ['XDG=~/old\nXDG=$(xdg dir)\nexport CODEX_HOME=$XDG/codex', '$XDG/codex'],
      ['export CODEX_HOME=~/old\nexport CODEX_HOME=$UNKNOWN/codex', '$UNKNOWN/codex'],
      ['XDG=~/xdg cmd\nexport CODEX_HOME=$XDG/codex', '$XDG/codex'],
      ['XDG=~/old\nunset XDG\nexport CODEX_HOME=$XDG/codex', '$XDG/codex'],
      ['XDG=~/old\n[ -d / ] && XDG=/new\nexport CODEX_HOME=$XDG/codex', '$XDG/codex'],
      // Heredoc text assigns nothing; a pipeline or background job assigns in a subshell.
      ...["cat <<'EOF' >/dev/null\nXDG=/no\nEOF", 'XDG=/no | cat', 'XDG=/no &'].map(
        (lines): [string, string] => [
          `${lines}\nexport CODEX_HOME=\${XDG:-/a}/codex`,
          '${XDG:-/a}/codex'
        ]
      ),
      ['cat <<EOF\ntext\nEOF\nXDG=~/new\nexport CODEX_HOME=$XDG/codex', `${dir}/new/codex`],
      ['XDG=~/xdg && cmd\nexport CODEX_HOME=$XDG/codex', `${dir}/xdg/codex`],
      ['f() {\n  XDG=/fn\n}\nexport CODEX_HOME=${XDG:-/a}/codex', '${XDG:-/a}/codex'],
      ['f() {\n  CODEX_HOME=/fn\n}\nexport CODEX_HOME="${CODEX_HOME:-$HOME/a}"', `${dir}/a`],
      // Code this parser doesn't read may change any variable.
      ...[
        '[ -f ~/.l ] && . ~/.l',
        '[ -s ~/.l ] && \\. ~/.l',
        'eval "$(cmd)"',
        "emulate sh -c '. ~/.l'",
        'read -r XDG < ~/.v',
        'export A=$(b c); source ~/.l'
      ].map((line): [string, string] => [
        `XDG=~/old\n${line}\nexport CODEX_HOME=$XDG/codex`,
        '$XDG/codex'
      ]),
      ['source ~/.l\nXDG=~/new\nexport CODEX_HOME=$XDG/codex', `${dir}/new/codex`],
      // A variable these files never assign may come from a sourced file, so its default is only a guess.
      ['export CODEX_HOME="${XDG:-$HOME/.config}/codex"', `\${XDG:-${dir}/.config}/codex`],
      [
        'source ~/.zshrc.local\nexport CODEX_HOME="${MY_CODEX_HOME:-$HOME/.codex}"',
        `\${MY_CODEX_HOME:-${dir}/.codex}`
      ],
      ["XDG=~/xdg\nexport CODEX_HOME='$XDG/codex'", '$XDG/codex'],
      ['XDG=~/xdg\nexport CODEX_HOME="\\$XDG/codex"', '$XDG/codex']
    ]
    const resolved = cases.map(([content]) => {
      __resetShellStartupEnvCache()
      writeFileSync(join(dir, '.bash_profile'), `${content}\n`)
      return readBashStartupEnvVar('CODEX_HOME', dir, '')
    })
    expect(resolved).toEqual(cases.map(([, expected]) => expected))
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
    'expands variables from an earlier startup file or the session',
    () => {
      const dir = mkdtempSync(join(tmpdir(), 'orca-shell-startup-env-'))
      home = dir
      writeFileSync(join(dir, '.zshrc'), 'export CODEX_HOME="$XDG_CONFIG_HOME/codex"\n')
      expect(readShellStartupEnvVar('CODEX_HOME', dir, '/bin/zsh', '/session')).toBe(
        '/session/codex'
      )
      __resetShellStartupEnvCache()
      writeFileSync(join(dir, '.zshenv'), 'export XDG_CONFIG_HOME="$HOME/.config"\n')
      expect(readShellStartupEnvVar('CODEX_HOME', dir, '/bin/zsh', '/session')).toBe(
        `${dir}/.config/codex`
      )
    }
  )

  it.skipIf(process.platform === 'win32')(
    'uses the XDG_CONFIG_HOME default only while the session and earlier lines leave it unset',
    () => {
      const dir = mkdtempSync(join(tmpdir(), 'orca-shell-startup-env-'))
      home = dir
      const codexHome = 'export CODEX_HOME="${XDG_CONFIG_HOME:-$HOME/.config}/codex"\n'
      const read = (before: string, configHome: string): string | undefined => {
        __resetShellStartupEnvCache()
        writeFileSync(join(dir, '.zshrc'), `${before}${codexHome}`)
        return readShellStartupEnvVar('CODEX_HOME', dir, '/bin/zsh', configHome)
      }
      expect(read('', '')).toBe(`${dir}/.config/codex`)
      expect(read('', '/session')).toBe('/session/codex')
      expect(read('XDG_CONFIG_HOME=~/xdg\n', '')).toBe(`${dir}/xdg/codex`)
      expect(read(': "${XDG_CONFIG_HOME:=$HOME/w}"\n', '')).toBe(
        `\${XDG_CONFIG_HOME:-${dir}/.config}/codex`
      )
      expect(read('source ~/.x\n', '')).toBe(`\${XDG_CONFIG_HOME:-${dir}/.config}/codex`)
      // `-` without a colon keeps a session value that is set but empty.
      writeFileSync(join(dir, '.zshrc'), 'export CODEX_HOME="${XDG_CONFIG_HOME-$HOME/c}/codex"\n')
      __resetShellStartupEnvCache()
      expect(readShellStartupEnvVar('CODEX_HOME', dir, '/bin/zsh', '')).toBe('/codex')
    }
  )

  it.skipIf(process.platform === 'win32')(
    'does not build other values from a default that a sourced file may override',
    async () => {
      const dir = mkdtempSync(join(tmpdir(), 'orca-shell-startup-env-'))
      home = dir
      writeFileSync(
        join(dir, '.zshrc'),
        'source ~/.x\nexport XDG_CONFIG_HOME="${XDG_CONFIG_HOME:-$HOME/c}"\nexport CODEX_HOME="$XDG_CONFIG_HOME/codex"\n'
      )
      await expect(
        readShellStartupEnvVarsAsync(['XDG_CONFIG_HOME', 'CODEX_HOME'], dir, '/bin/zsh', '')
      ).resolves.toEqual({
        XDG_CONFIG_HOME: [`${dir}/c`],
        CODEX_HOME: [`\${XDG_CONFIG_HOME:-${dir}/c}/codex`]
      })
    }
  )

  it
    .skipIf(process.platform === 'win32')
    .each([
      'ZDOTDIR="$HOME/.config/zsh"',
      'ZDOTDIR="$HOME/.config/zsh";',
      'ZDOTDIR="${XDG_CONFIG_HOME:-$HOME/.config}/zsh"'
    ])('follows a ZDOTDIR that .zshenv sets without export, as zsh does: %s', (zshEnvLine) => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-shell-startup-env-'))
    home = dir
    mkdirSync(join(dir, '.config', 'zsh'), { recursive: true })
    writeFileSync(join(dir, '.zshenv'), `${zshEnvLine}\n`)
    writeFileSync(join(dir, '.config', 'zsh', '.zshrc'), 'export CODEX_HOME="$HOME/.codex-work"\n')
    expect(readShellStartupEnvVar('CODEX_HOME', dir, '/bin/zsh', '')).toBe(`${dir}/.codex-work`)
  })

  it.skipIf(process.platform === 'win32')(
    'forgets fish variables once a line sources other code',
    () => {
      const dir = mkdtempSync(join(tmpdir(), 'orca-shell-startup-env-'))
      home = dir
      mkdirSync(join(dir, '.config', 'fish'), { recursive: true })
      const read = (line: string): string | undefined => {
        __resetShellStartupEnvCache()
        writeFileSync(
          join(dir, '.config', 'fish', 'config.fish'),
          `set -gx XDG ~/old\n${line}\nset -gx CODEX_HOME $XDG/codex\n`
        )
        return readShellStartupEnvVar('CODEX_HOME', dir, '/usr/bin/fish', '')
      }
      expect(read('')).toBe(`${dir}/old/codex`)
      expect(read('cmd init fish | source')).toBe('$XDG/codex')
      expect(read('set -gx A b; source ~/.l')).toBe('$XDG/codex')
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
