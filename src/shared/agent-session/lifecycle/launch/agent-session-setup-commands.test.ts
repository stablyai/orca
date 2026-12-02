import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { agentSessionSignInCommand } from './agent-session-setup-commands'

const signIn = (
  agent: string,
  commandOverride: string | undefined,
  shell: 'posix' | 'powershell' | 'cmd' | null,
  account?: 'system'
) => agentSessionSignInCommand(agent, { remote: false, shell, commandOverride, account })

describe('sign-in honors the Command setting', () => {
  it('keeps the stock bare line without a usable override', () => {
    expect(signIn('codex', undefined, 'posix')).toBe('codex login')
    expect(signIn('codex', '  ', 'powershell')).toBe('codex login')
    // Chat refuses a Command with shell expansion, so sign-in falls back like it.
    expect(signIn('codex', '$HOME/bin/codex', 'posix')).toBe('codex login')
  })

  it('quotes the configured program per shell', () => {
    expect(signIn('codex', "'/opt/my tools/codex'", 'posix')).toBe(
      "env '/opt/my tools/codex' login"
    )
    expect(signIn('codex', 'codex --profile x', 'powershell')).toBe(
      "& (Get-Command 'codex' -CommandType Application,ExternalScript -ErrorAction Stop | Select-Object -First 1).Source --profile x login"
    )
    expect(signIn('pi', 'my-pi', 'powershell')).toBe(
      "& (Get-Command 'my-pi' -CommandType Application,ExternalScript -ErrorAction Stop | Select-Object -First 1).Source"
    )
    expect(signIn('codex', '"C:\\My Tools\\codex.exe"', 'powershell')).toBe(
      "& 'C:\\My Tools\\codex.exe' login"
    )
    expect(signIn('codex', '"C:\\O\'Neil\\codex.exe"', 'powershell')).toBe(
      "& 'C:\\O''Neil\\codex.exe' login"
    )
    expect(signIn('codex', '"C:\\My Tools\\codex.exe"', 'cmd')).toBe(
      '"C:\\My Tools\\codex.exe" login'
    )
    expect(signIn('codex', 'C:\\tools\\codex.exe', 'cmd')).toBe('C:\\tools\\codex.exe login')
    expect(signIn('codex', '"C:\\My Tools\\codex.exe"', null)).toBe('codex login')
    expect(signIn('codex', 'C:/tools/codex.exe', 'cmd')).toBe('"C:/tools/codex.exe" login')
    expect(signIn('codex', 'mise exec -- codex', 'powershell')).toBe(
      "& (Get-Command 'mise' -CommandType Application,ExternalScript -ErrorAction Stop | Select-Object -First 1).Source exec '--' codex login"
    )
  })

  it('falls back to the stock line where a shell would change the Command', () => {
    expect(signIn('codex', '~/bin/codex.exe', 'cmd')).toBe('codex login')
    expect(signIn('codex', 'node ~/codex.js', 'powershell')).toBe('codex login')
    expect(signIn('codex', `codex.exe -c 'a="b"'`, 'powershell')).toBe('codex login')
    expect(signIn('codex', '~\\bin\\codex.exe', 'posix')).toBe('codex login')
    expect(signIn('codex', 'node C:\\w.js "--%" "a b"', 'powershell')).toBe('codex login')
    expect(signIn('codex', 'TIME.exe -p codex', 'cmd')).toBe('codex login')
    expect(signIn('codex', '-x codex', 'posix')).toBe('codex login')
    expect(signIn('codex', 'a=b', 'posix')).toBe('codex login')
    expect(signIn('codex', './a=b', 'posix')).toBe('codex login')
    expect(signIn('codex', '/opt/a=b/codex', 'posix')).toBe('codex login')
  })

  it('parses a Windows Command on Windows even in Git Bash', () => {
    const line = agentSessionSignInCommand('codex', {
      remote: false,
      shell: 'posix',
      platform: 'win32',
      commandOverride: 'node "C:\\My Tools\\codex.js"'
    })
    expect(line).toBe(`env node 'C:'"\\\\"'My Tools'"\\\\"'codex.js' login`)
  })

  it('runs the configured Claude for a system sign-in in every shell', () => {
    const override = '"C:\\My Tools\\claude.exe"'
    expect(signIn('claude', override, 'powershell', 'system')).toContain(
      "& 'C:\\My Tools\\claude.exe' auth login }"
    )
    expect(signIn('claude', override, 'cmd', 'system')).toMatch(
      /& "C:\\My Tools\\claude\.exe" auth login$/
    )
    // Bare overrides resolve past PowerShell functions/aliases via Get-Command.
    expect(signIn('claude', 'CLAUDE --verbose', 'powershell', 'system')).toContain(
      "& (Get-Command 'CLAUDE' -CommandType Application,ExternalScript -ErrorAction Stop | Select-Object -First 1).Source --verbose auth login }"
    )
    expect(signIn('claude', 'my-claude --verbose', 'powershell', 'system')).toContain(
      "& (Get-Command 'my-claude' -CommandType Application,ExternalScript -ErrorAction Stop | Select-Object -First 1).Source --verbose auth login }"
    )
  })

  // Why real shells: the line must reach the configured external executable past builtins, keywords and functions.
  it.skipIf(process.platform === 'win32')(
    'sh, bash, zsh and fish run builtin-named, keyword-named, shadowed and home-relative programs',
    () => {
      const root = mkdtempSync(join(tmpdir(), 'orca-sign-in-'))
      try {
        const bin = join(root, 'my bin')
        mkdirSync(bin)
        for (const name of ['echo', 'begin', 'time', 'codex']) {
          writeFileSync(join(bin, name), `#!/bin/sh\nprintf '%s\\n' "$@" > "${root}/argv"\n`)
          chmodSync(join(bin, name), 0o755)
        }
        const env = { ...process.env, HOME: root, PATH: `${bin}:${process.env.PATH ?? ''}` }
        const shells = ['sh', 'bash', 'zsh', 'fish'].filter((shell) => {
          try {
            execFileSync('/bin/sh', ['-c', `command -v ${shell}`], { stdio: 'ignore' })
            return true
          } catch {
            return false
          }
        })
        for (const shell of shells) {
          for (const command of [
            "echo --x 'y z'",
            "begin --x 'y z'",
            "time --x 'y z'",
            "'~/my bin/begin' --x 'y z'"
          ]) {
            rmSync(join(root, 'argv'), { force: true })
            execFileSync(shell, ['-c', signIn('codex', command, 'posix') ?? 'false'], { env })
            expect(readFileSync(join(root, 'argv'), 'utf8'), `${shell}: ${command}`).toBe(
              '--x\ny z\nlogin\n'
            )
          }
          // Shadow `codex` with a shell function; the sign-in line must still invoke the external binary.
          rmSync(join(root, 'argv'), { force: true })
          const shadow =
            shell === 'fish'
              ? 'function codex; echo SHADOWED; exit 99; end; '
              : 'codex() { echo SHADOWED; return 99; }; '
          execFileSync(shell, ['-c', `${shadow}${signIn('codex', "codex --x 'y z'", 'posix')}`], {
            env
          })
          expect(readFileSync(join(root, 'argv'), 'utf8'), `${shell}: shadowed codex`).toBe(
            '--x\ny z\nlogin\n'
          )
        }
      } finally {
        rmSync(root, { recursive: true, force: true })
      }
    }
  )

  it.skipIf(process.platform === 'win32')(
    'POSIX sh runs quoted and builtin-named programs for Claude system sign-in',
    () => {
      const root = mkdtempSync(join(tmpdir(), 'orca-sign-in-'))
      try {
        const dir = join(root, `a b "q`)
        mkdirSync(dir)
        const program = join(dir, 'claude')
        writeFileSync(program, `#!/bin/sh\nprintf '%s\\n' "$@" > "${root}/argv"\n`)
        chmodSync(program, 0o755)
        const line = signIn('claude', `'${program}' --x 'y z'`, 'posix', 'system')
        execFileSync('/bin/sh', ['-c', line ?? 'false'])
        expect(readFileSync(join(root, 'argv'), 'utf8')).toBe('--x\ny z\nauth\nlogin\n')

        const bin = join(root, 'bin')
        mkdirSync(bin)
        const echoBin = join(bin, 'echo')
        writeFileSync(echoBin, `#!/bin/sh\nprintf '%s\\n' "$@" > "${root}/argv"\n`)
        chmodSync(echoBin, 0o755)
        rmSync(join(root, 'argv'), { force: true })
        const echoLine = signIn('claude', "echo --x 'y z'", 'posix', 'system')
        execFileSync('/bin/sh', ['-c', echoLine ?? 'false'], {
          env: { ...process.env, PATH: `${bin}:${process.env.PATH ?? ''}` }
        })
        expect(readFileSync(join(root, 'argv'), 'utf8')).toBe('--x\ny z\nauth\nlogin\n')
      } finally {
        rmSync(root, { recursive: true, force: true })
      }
    }
  )
})
