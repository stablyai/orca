import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  isPosixAliasNameCandidate,
  parsePosixAliasBody,
  parsePosixAliasOutput
} from './posix-shell-alias-parser'
import {
  posixAliasProbeSpec,
  probePosixShellAlias,
  resolvePosixShellAliasAsync
} from './posix-shell-alias-resolution'

const tempDirs: string[] = []

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'orca-posix-alias-'))
  tempDirs.push(dir)
  return dir
}

function writeExecutable(dir: string, name: string): string {
  const filePath = join(dir, name)
  writeFileSync(filePath, '#!/bin/sh\nexit 0\n')
  chmodSync(filePath, 0o755)
  return filePath
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      rmSync(dir, { recursive: true, force: true })
    }
  }
})

describe('isPosixAliasNameCandidate', () => {
  it('accepts bare POSIX alias names and rejects paths, flags, and shell syntax', () => {
    for (const valid of ['oc', 'my-oc', 'oc_2', 'oc.work', 'oc+proxy', 'oc:1', 'oc@dev']) {
      expect(isPosixAliasNameCandidate(valid)).toBe(true)
    }
    for (const invalid of [
      '',
      '-oc',
      '/usr/bin/oc',
      './oc',
      '~/bin/oc',
      'oc\\bin',
      'oc arg',
      'FOO=bar',
      'oc;id',
      'oc|cat',
      '$(id)'
    ]) {
      expect(isPosixAliasNameCandidate(invalid)).toBe(false)
    }
  })
})

describe('parsePosixAliasOutput', () => {
  it('parses zsh and bash alias formats including escaped quotes and ANSI-C quoting', () => {
    expect(
      parsePosixAliasOutput(
        "oc='HTTPS_PROXY=http://127.0.0.1:7890 HTTP_PROXY=http://127.0.0.1:7890 opencode'\n",
        'oc'
      )
    ).toBe('HTTPS_PROXY=http://127.0.0.1:7890 HTTP_PROXY=http://127.0.0.1:7890 opencode')

    expect(parsePosixAliasOutput('oc=opencode\n', 'oc')).toBe('opencode')

    expect(
      parsePosixAliasOutput("oc='opencode --msg \"hello world\" --note '\\''it'\\'\n", 'oc')
    ).toBe(`opencode --msg "hello world" --note 'it'`)

    expect(parsePosixAliasOutput('oc=$\'opencode --msg "a\\tb"\'\n', 'oc')).toBe(
      'opencode --msg "a\tb"'
    )

    expect(
      parsePosixAliasOutput(
        "alias oc='HTTPS_PROXY=http://127.0.0.1:7890 opencode --port 4096'\n",
        'oc'
      )
    ).toBe('HTTPS_PROXY=http://127.0.0.1:7890 opencode --port 4096')

    expect(parsePosixAliasOutput("alias oc='opencode --note '\\''it'\\'''\n", 'oc')).toBe(
      "opencode --note 'it'"
    )
  })

  it('extracts fenced alias output cleanly while ignoring noisy stdout banners', () => {
    const spec = posixAliasProbeSpec('/bin/zsh', 'oc')
    expect(spec).not.toBeNull()
    const noisyStdout = [
      '\u001b[32mWelcome to Oh My Zsh!\u001b[0m',
      'Some MOTD line',
      `${spec!.beginMarker}oc='HTTPS_PROXY=http://127.0.0.1:7890 opencode'\n${spec!.endMarker}`,
      'logout'
    ].join('\n')
    const captured = spec!.readStdout(noisyStdout)
    expect(captured).not.toBeNull()
    expect(parsePosixAliasOutput(captured!, 'oc')).toBe(
      'HTTPS_PROXY=http://127.0.0.1:7890 opencode'
    )
  })

  it('returns null for empty, mismatched, or malformed alias output', () => {
    expect(parsePosixAliasOutput('', 'oc')).toBeNull()
    expect(parsePosixAliasOutput("other='opencode'\n", 'oc')).toBeNull()
    expect(parsePosixAliasOutput("oc='unclosed\n", 'oc')).toBeNull()
  })

  it('trims leading and trailing line endings linearly even with thousands of literal newlines', () => {
    const innerNewlines = '\n'.repeat(16_000)
    const decoded = parsePosixAliasOutput(`\r\n\nalias oc='opencode${innerNewlines}'\r\n`, 'oc')
    expect(decoded).toBe(`opencode${innerNewlines}`)
    expect(parsePosixAliasBody(decoded!)).toEqual({ ok: false, reason: 'unsupportedSyntax' })
  })

  it('passes the alias name as a positional parameter and skips unsupported non-POSIX shells', () => {
    const zshSpec = posixAliasProbeSpec('/bin/zsh', 'oc')
    expect(zshSpec).not.toBeNull()
    expect(zshSpec!.args[0]).toBe('-lic')
    expect(zshSpec!.args[2]).toBe('_')
    expect(zshSpec!.args[3]).toBe('oc')
    expect(zshSpec!.args[1]).not.toContain('oc')

    expect(posixAliasProbeSpec('/opt/homebrew/bin/fish', 'oc')).toBeNull()
    expect(posixAliasProbeSpec('/usr/local/bin/nu', 'oc')).toBeNull()
    expect(posixAliasProbeSpec('/bin/tcsh', 'oc')).toBeNull()
  })
})

describe('parsePosixAliasBody', () => {
  it('parses leading env assignments, env wrapper, command wrapper, and quoted args', () => {
    expect(
      parsePosixAliasBody(
        'HTTPS_PROXY=http://127.0.0.1:7890 HTTP_PROXY=http://127.0.0.1:7890 opencode'
      )
    ).toEqual({
      ok: true,
      program: 'opencode',
      args: [],
      env: {
        HTTPS_PROXY: 'http://127.0.0.1:7890',
        HTTP_PROXY: 'http://127.0.0.1:7890'
      }
    })

    expect(
      parsePosixAliasBody('env HTTPS_PROXY=http://127.0.0.1:7890 opencode --port 4096')
    ).toEqual({
      ok: true,
      program: 'opencode',
      args: ['--port', '4096'],
      env: { HTTPS_PROXY: 'http://127.0.0.1:7890' }
    })

    expect(parsePosixAliasBody('/usr/bin/env FOO="bar baz" opencode --flag "hello world"')).toEqual(
      {
        ok: true,
        program: 'opencode',
        args: ['--flag', 'hello world'],
        env: { FOO: 'bar baz' }
      }
    )

    expect(parsePosixAliasBody('env -- FOO=bar opencode --port 4096')).toEqual({
      ok: true,
      program: 'opencode',
      args: ['--port', '4096'],
      env: { FOO: 'bar' }
    })

    // `--` after assignments is treated by `env` as the utility name, not an option terminator.
    expect(parsePosixAliasBody('env FOO=bar -- opencode')).toEqual({
      ok: true,
      program: '--',
      args: ['opencode'],
      env: { FOO: 'bar' }
    })

    expect(
      parsePosixAliasBody(
        'HTTPS_PROXY="http://user:p?a=1&b=2@127.0.0.1:7890" command -- opencode --model foo'
      )
    ).toEqual({
      ok: true,
      program: 'opencode',
      args: ['--model', 'foo'],
      env: { HTTPS_PROXY: 'http://user:p?a=1&b=2@127.0.0.1:7890' }
    })
  })

  it('expands unquoted leading tildes in assignments, preserves quoted tildes, and rejects ~otheruser', () => {
    expect(parsePosixAliasBody('FOO=~/config opencode', { homePath: '/Users/alice' })).toEqual({
      ok: true,
      program: 'opencode',
      args: [],
      env: { FOO: '/Users/alice/config' }
    })

    expect(parsePosixAliasBody('FOO=~ opencode', { homePath: '/Users/alice' })).toEqual({
      ok: true,
      program: 'opencode',
      args: [],
      env: { FOO: '/Users/alice' }
    })

    expect(
      parsePosixAliasBody('FOO=\'~/config\' BAR="~/other" BAZ=\\~/escaped opencode', {
        homePath: '/Users/alice'
      })
    ).toEqual({
      ok: true,
      program: 'opencode',
      args: [],
      env: { FOO: '~/config', BAR: '~/other', BAZ: '~/escaped' }
    })

    expect(
      parsePosixAliasBody('PATH=~/bin:~/local/bin opencode', { homePath: '/Users/alice' })
    ).toEqual({
      ok: true,
      program: 'opencode',
      args: [],
      env: { PATH: '/Users/alice/bin:/Users/alice/local/bin' }
    })

    expect(parsePosixAliasBody('FOO=~other/config opencode', { homePath: '/Users/alice' })).toEqual(
      { ok: false, reason: 'unsupportedSyntax' }
    )
  })

  it('rejects unsupported shell metacharacters, expansions, and missing targets cleanly', () => {
    for (const unsupported of [
      'opencode | tee /tmp/out.log',
      'opencode && echo done',
      'opencode || true',
      'opencode; echo done',
      'opencode > /tmp/out.log',
      'HTTPS_PROXY=$(cat /tmp/proxy) opencode',
      'HTTPS_PROXY=`cat /tmp/proxy` opencode',
      'HTTPS_PROXY=$MY_PROXY opencode',
      'HTTPS_PROXY="$MY_PROXY" opencode',
      'opencode *.ts',
      'opencode\necho hi',
      'opencode "unclosed',
      'command -v opencode'
    ]) {
      expect(parsePosixAliasBody(unsupported)).toEqual({
        ok: false,
        reason: 'unsupportedSyntax'
      })
    }

    expect(parsePosixAliasBody('   ')).toEqual({ ok: false, reason: 'empty' })
    expect(parsePosixAliasBody('HTTPS_PROXY=http://127.0.0.1:7890')).toEqual({
      ok: false,
      reason: 'missingProgram'
    })
    expect(parsePosixAliasBody('env HTTPS_PROXY=http://127.0.0.1:7890')).toEqual({
      ok: false,
      reason: 'missingProgram'
    })
  })
})

describe('resolvePosixShellAliasAsync', () => {
  it('resolves chained aliases with left-to-right (inner-wins) env precedence and inner-before-outer args', async () => {
    const aliases: Record<string, string> = {
      myoc: 'HTTPS_PROXY=http://127.0.0.1:9999 EXTRA=1 oc --debug',
      oc: 'HTTPS_PROXY=http://127.0.0.1:7890 HTTP_PROXY=http://127.0.0.1:7890 opencode --port 4096'
    }
    const result = await resolvePosixShellAliasAsync('myoc', {
      resolveExecutable: async (program) =>
        program === 'opencode' ? '/opt/homebrew/bin/opencode' : null,
      lookupAlias: async (name) => aliases[name] ?? null
    })
    expect(result).toEqual({
      status: 'resolved',
      command: '/opt/homebrew/bin/opencode',
      program: 'opencode',
      prefixArgs: ['--port', '4096', '--debug'],
      envOverrides: {
        HTTPS_PROXY: 'http://127.0.0.1:7890',
        EXTRA: '1',
        HTTP_PROXY: 'http://127.0.0.1:7890'
      }
    })
  })

  it('rejects `env FOO=bar -- opencode` as missing `--` rather than stripping `--`', async () => {
    const result = await resolvePosixShellAliasAsync('badenv', {
      resolveExecutable: async (program) =>
        program === 'opencode' ? '/opt/homebrew/bin/opencode' : null,
      lookupAlias: async (name) => (name === 'badenv' ? 'env FOO=bar -- opencode' : null)
    })
    expect(result).toEqual({
      status: 'targetNotFound',
      alias: 'badenv',
      targetProgram: '--'
    })
  })

  it('detects alias cycles and excessive chaining depth without looping forever', async () => {
    const cyclic: Record<string, string> = {
      a: 'b --one',
      b: 'a --two'
    }
    expect(
      await resolvePosixShellAliasAsync('a', {
        resolveExecutable: async () => null,
        lookupAlias: async (name) => cyclic[name] ?? null
      })
    ).toEqual({ status: 'cycle', alias: 'a' })

    const selfCyclic: Record<string, string> = {
      oc: 'HTTPS_PROXY=http://127.0.0.1:7890 oc'
    }
    expect(
      await resolvePosixShellAliasAsync('oc', {
        resolveExecutable: async () => null,
        lookupAlias: async (name) => selfCyclic[name] ?? null
      })
    ).toEqual({ status: 'cycle', alias: 'oc' })
  })

  it('reports targetNotFound when an alias points to a nonexistent binary', async () => {
    const result = await resolvePosixShellAliasAsync('oc', {
      resolveExecutable: async () => null,
      lookupAlias: async (name) =>
        name === 'oc' ? 'HTTPS_PROXY=http://127.0.0.1:7890 /nonexistent/opencode' : null
    })
    expect(result).toEqual({
      status: 'targetNotFound',
      alias: 'oc',
      targetProgram: '/nonexistent/opencode'
    })
  })

  it('reports unsupportedSyntax when an alias body uses shell operators', async () => {
    const result = await resolvePosixShellAliasAsync('oc', {
      resolveExecutable: async () => '/usr/local/bin/opencode',
      lookupAlias: async (name) => (name === 'oc' ? 'opencode | tee /tmp/oc.log' : null)
    })
    expect(result).toEqual({ status: 'unsupportedSyntax', alias: 'oc' })
  })

  it('returns notFound cleanly for unsupported shells without invoking lookup', async () => {
    const result = await resolvePosixShellAliasAsync('oc', {
      shellPath: '/opt/homebrew/bin/fish',
      resolveExecutable: async () => '/usr/local/bin/opencode'
    })
    expect(result).toEqual({ status: 'notFound' })
  })
})

const describePosix = process.platform === 'win32' ? describe.skip : describe

describePosix('probePosixShellAlias live shell integration', () => {
  it('resolves aliases from a noisy zshrc and picks up edits on the next call', async () => {
    if (!existsSync('/bin/zsh')) {
      return
    }
    const zdotdir = createTempDir()
    const binDir = createTempDir()
    const opencodePath = writeExecutable(binDir, 'opencode')
    writeFileSync(
      join(zdotdir, '.zshrc'),
      [
        'printf "\\033[36mNoisy zshrc banner\\033[0m\\n"',
        "alias oc='HTTPS_PROXY=http://127.0.0.1:7890 HTTP_PROXY=http://127.0.0.1:7890 opencode --port 4096'"
      ].join('\n')
    )
    const first = await resolvePosixShellAliasAsync('oc', {
      shellPath: '/bin/zsh',
      env: { ...process.env, HOME: zdotdir, ZDOTDIR: zdotdir },
      resolveExecutable: async (program) => (program === 'opencode' ? opencodePath : null)
    })
    expect(first).toEqual({
      status: 'resolved',
      command: opencodePath,
      program: 'opencode',
      prefixArgs: ['--port', '4096'],
      envOverrides: {
        HTTPS_PROXY: 'http://127.0.0.1:7890',
        HTTP_PROXY: 'http://127.0.0.1:7890'
      }
    })

    // Editing .zshrc must take effect immediately on the next start (no stale cross-launch cache).
    writeFileSync(
      join(zdotdir, '.zshrc'),
      "alias oc='HTTPS_PROXY=http://127.0.0.1:7891 opencode --port 4097'\n"
    )
    const second = await resolvePosixShellAliasAsync('oc', {
      shellPath: '/bin/zsh',
      env: { ...process.env, HOME: zdotdir, ZDOTDIR: zdotdir },
      resolveExecutable: async (program) => (program === 'opencode' ? opencodePath : null)
    })
    expect(second).toEqual({
      status: 'resolved',
      command: opencodePath,
      program: 'opencode',
      prefixArgs: ['--port', '4097'],
      envOverrides: { HTTPS_PROXY: 'http://127.0.0.1:7891' }
    })
  })

  it('resolves bash aliases defined only in .bashrc even without .bash_profile', async () => {
    if (!existsSync('/bin/bash')) {
      return
    }
    const home = createTempDir()
    writeFileSync(
      join(home, '.bashrc'),
      [
        'echo "Noisy bashrc banner"',
        "alias oc='env HTTPS_PROXY=http://127.0.0.1:7890 opencode --port 4096'"
      ].join('\n')
    )
    const raw = await probePosixShellAlias('/bin/bash', 'oc', {
      env: { ...process.env, HOME: home }
    })
    expect(raw).toBe('env HTTPS_PROXY=http://127.0.0.1:7890 opencode --port 4096')
  })

  it('degrades gracefully on shell probe timeout without hanging', async () => {
    if (!existsSync('/bin/zsh')) {
      return
    }
    const zdotdir = createTempDir()
    writeFileSync(join(zdotdir, '.zshrc'), 'sleep 30\nalias oc="opencode"\n')
    const result = await probePosixShellAlias('/bin/zsh', 'oc', {
      env: { ...process.env, HOME: zdotdir, ZDOTDIR: zdotdir },
      timeoutMs: 250
    })
    expect(result).toBeNull()
  })
})
