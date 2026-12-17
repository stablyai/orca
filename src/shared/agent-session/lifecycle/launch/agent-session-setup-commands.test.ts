import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { encodePowerShellCommand } from '../../../shell/launch/powershell-command-encoding'
import {
  agentSessionInstallCommand,
  agentSessionSignInCommand,
  agentSessionSignInDisplayCommand
} from './agent-session-setup-commands'

const signIn = (
  agent: string,
  commandOverride: string | undefined,
  shell: 'posix' | 'powershell' | 'cmd' | null,
  account?: 'system'
) => agentSessionSignInCommand(agent, { remote: false, shell, commandOverride, account })

const psBareLookup = (name: string) =>
  `& ($(if ($c = Get-Command '${name}' -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1) { $c } else { Get-Command '${name}' -CommandType ExternalScript -ErrorAction Stop | Select-Object -First 1 })).Source`

describe('sign-in honors the Command setting', () => {
  it('keeps the stock bare line without a usable override or when naming only the stock CLI', () => {
    expect(signIn('codex', undefined, 'posix')).toBe('codex login')
    expect(signIn('codex', '  ', 'powershell')).toBe('codex login')
    expect(signIn('codex', 'codex', 'posix')).toBe('codex login')
    expect(signIn('codex', 'codex', 'powershell')).toBe('codex login')
    expect(signIn('codex', 'CODEX', 'powershell')).toBe('codex login')
    // Chat refuses a Command with shell expansion, so sign-in falls back like it.
    expect(signIn('codex', '$HOME/bin/codex', 'posix')).toBe('codex login')
  })

  it('quotes the configured program per shell', () => {
    expect(signIn('codex', "'/opt/my tools/codex'", 'posix')).toBe(
      "command env '/opt/my tools/codex' login"
    )
    expect(signIn('codex', 'codex --profile x', 'powershell')).toBe(
      `${psBareLookup('codex')} --profile x login`
    )
    expect(signIn('pi', 'my-pi', 'powershell')).toBe(psBareLookup('my-pi'))
    expect(signIn('codex', '"C:\\My Tools\\codex.exe"', 'powershell')).toBe(
      "& 'C:\\My Tools\\codex.exe' login"
    )
    expect(signIn('codex', '"C:\\O\'Neil\\codex.exe"', 'powershell')).toBe(
      "& 'C:\\O''Neil\\codex.exe' login"
    )
    expect(signIn('codex', 'node -r.\\hook.js codex.js', 'powershell')).toBe(
      `${psBareLookup('node')} '-r.\\hook.js' codex.js login`
    )
    expect(signIn('codex', '"C:\\My Tools\\codex.exe"', 'cmd')).toBe(
      '"C:\\My Tools\\codex.exe" login'
    )
    expect(signIn('codex', 'C:\\tools\\codex.exe', 'cmd')).toBe('"C:\\tools\\codex.exe" login')
    expect(signIn('codex', 'path\\to\\codex.exe', 'cmd')).toBe('"path\\to\\codex.exe" login')
    expect(signIn('codex', 'TIME.exe -p codex', 'cmd')).toBe('"TIME.exe" -p codex login')
    expect(signIn('codex', '"C:\\My Tools\\codex.exe"', null)).toBe('codex login')
    expect(signIn('codex', 'C:/tools/codex.exe', 'cmd')).toBe('"C:/tools/codex.exe" login')
    expect(signIn('codex', 'mise exec -- codex', 'powershell')).toBe(
      `${psBareLookup('mise')} exec '--' codex login`
    )
  })

  it('omits shell-dispatch wrappers from the human-readable display command', () => {
    expect(
      agentSessionSignInDisplayCommand('codex', {
        remote: false,
        shell: 'powershell',
        commandOverride: 'codex --profile x'
      })
    ).toBe('codex --profile x login')
    expect(
      agentSessionSignInDisplayCommand('codex', {
        remote: false,
        shell: 'posix',
        commandOverride: "'/opt/my tools/codex'"
      })
    ).toBe('/opt/my tools/codex login')
    expect(
      agentSessionSignInDisplayCommand('claude', {
        remote: false,
        shell: 'posix',
        account: 'system',
        commandOverride: 'my-claude --verbose'
      })
    ).toBe('my-claude --verbose auth login')
  })

  it('falls back to the stock line where a shell would change the Command', () => {
    expect(signIn('codex', '~/bin/codex.exe', 'cmd')).toBe('codex login')
    expect(signIn('codex', 'node ~/codex.js', 'powershell')).toBe('codex login')
    expect(signIn('codex', `codex.exe -c 'a="b"'`, 'powershell')).toBe('codex login')
    expect(signIn('codex', '~\\bin\\codex.exe', 'posix')).toBe('codex login')
    expect(signIn('codex', 'node C:\\w.js "--%" "a b"', 'powershell')).toBe('codex login')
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
    expect(line).toBe(`command env node 'C:'"\\\\"'My Tools'"\\\\"'codex.js' login`)
  })

  it('runs the configured Claude for a system sign-in in every shell', () => {
    const override = '"C:\\My Tools\\claude.exe"'
    expect(signIn('claude', override, 'powershell', 'system')).toContain(
      "& 'C:\\My Tools\\claude.exe' auth login }"
    )
    expect(signIn('claude', override, 'cmd', 'system')).toMatch(
      /& "C:\\My Tools\\claude\.exe" auth login$/
    )
    // Bare overrides resolve past PowerShell functions/aliases via Get-Command (preferring Application).
    expect(signIn('claude', 'CLAUDE --verbose', 'powershell', 'system')).toContain(
      `${psBareLookup('CLAUDE')} --verbose auth login }`
    )
    expect(signIn('claude', 'my-claude --verbose', 'powershell', 'system')).toContain(
      `${psBareLookup('my-claude')} --verbose auth login }`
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
          // Shadow both `env` and `codex` with shell functions; the sign-in line must still invoke the external binary.
          rmSync(join(root, 'argv'), { force: true })
          const shadow =
            shell === 'fish'
              ? 'function env; echo SHADOW_ENV; exit 99; end; function codex; echo SHADOW_CODEX; exit 98; end; '
              : 'env() { echo SHADOW_ENV; return 99; }; codex() { echo SHADOW_CODEX; return 98; }; '
          execFileSync(shell, ['-c', `${shadow}${signIn('codex', "codex --x 'y z'", 'posix')}`], {
            env
          })
          expect(readFileSync(join(root, 'argv'), 'utf8'), `${shell}: shadowed env & codex`).toBe(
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
        expect(echoLine).not.toContain('exec command ')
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

const VIBE_WINDOWS_INSTALL =
  'irm https://astral.sh/uv/install.ps1 | iex; & "$env:USERPROFILE/.local/bin/uv.exe" tool install --python 3.12 mistral-vibe'

describe('agentSessionInstallCommand', () => {
  it('wraps a windowsInstallScript URL with irm | iex on win32', () => {
    expect(agentSessionInstallCommand('claude', 'win32')).toBe(
      'powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "irm https://claude.ai/install.ps1 | iex"'
    )
  })

  it('encodes a windowsInstallCommand so any Windows shell can run it', () => {
    // Hardcoded UTF-16LE base64 of VIBE_WINDOWS_INSTALL, so a wrong encoder cannot pass this test.
    expect(agentSessionInstallCommand('mistral-vibe', 'win32')).toBe(
      'powershell.exe -NoProfile -ExecutionPolicy Bypass -EncodedCommand ' +
        'aQByAG0AIABoAHQAdABwAHMAOgAvAC8AYQBzAHQAcgBhAGwALgBzAGgALwB1AHYALwBpAG4AcwB0AGEAbABsAC4AcABzADEAIAB8ACAAaQBlAHgAOwAgACYAIAAiACQAZQBuAHYAOgBVAFMARQBSAFAAUgBPAEYASQBMAEUALwAuAGwAbwBjAGEAbAAvAGIAaQBuAC8AdQB2AC4AZQB4AGUAIgAgAHQAbwBvAGwAIABpAG4AcwB0AGEAbABsACAALQAtAHAAeQB0AGgAbwBuACAAMwAuADEAMgAgAG0AaQBzAHQAcgBhAGwALQB2AGkAYgBlAA=='
    )
  })

  it('encodes PowerShell commands as UTF-16LE base64', () => {
    // Independently computed vector: base64 of the UTF-16LE bytes of 'irm x'.
    expect(encodePowerShellCommand('irm x')).toBe('aQByAG0AIAB4AA==')
    expect(encodePowerShellCommand(VIBE_WINDOWS_INSTALL)).not.toBe(btoa(VIBE_WINDOWS_INSTALL))
  })

  it('returns null on win32 when the agent has no Windows install action', () => {
    expect(agentSessionInstallCommand('kimi', 'win32')).toBeNull()
  })

  it('returns the POSIX install command on other platforms', () => {
    expect(agentSessionInstallCommand('mistral-vibe', 'darwin')).toBe(
      'curl -LsSf https://mistral.ai/vibe/install.sh | bash'
    )
  })
})
