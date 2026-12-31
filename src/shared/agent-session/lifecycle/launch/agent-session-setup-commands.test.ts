import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { encodePowerShellCommand } from '../../../shell/launch/powershell-command-encoding'
import {
  agentSessionInstallCommand,
  agentSessionSignInCommand,
  customAgentSignInCommand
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

  it('parses a Windows Command on Windows even in Git Bash', () => {
    const line = agentSessionSignInCommand('codex', {
      remote: false,
      shell: 'posix',
      platform: 'win32',
      commandOverride: 'node "C:\\My Tools\\codex.js"'
    })
    expect(line).toBe(`command env node 'C:'"\\\\"'My Tools'"\\\\"'codex.js' login`)
  })

  it('formats custom ACP sign-in commands per shell without dropping Windows quoting or execution-policy lookup', () => {
    expect(
      customAgentSignInCommand(
        ['C:\\Users\\dev\\AppData\\Roaming\\orca\\vibe.cmd', 'login'],
        'posix'
      )
    ).toBe(
      `'C:'"\\\\"'Users'"\\\\"'dev'"\\\\"'AppData'"\\\\"'Roaming'"\\\\"'orca'"\\\\"'vibe.cmd' login`
    )
    expect(customAgentSignInCommand(['vibe', 'login'], 'powershell')).toBe(
      `${psBareLookup('vibe')} login`
    )
    expect(customAgentSignInCommand(['C:\\Users\\a,b\\vibe.cmd', 'login'], 'powershell')).toBe(
      "& 'C:\\Users\\a,b\\vibe.cmd' login"
    )
    expect(customAgentSignInCommand(['C:\\Users\\a,b\\vibe.cmd', 'login'], 'cmd')).toBe(
      '"C:\\Users\\a,b\\vibe.cmd" login'
    )
    expect(customAgentSignInCommand(['C:\\Users\\dev\\vibe.cmd', 'login'], null)).toBeNull()
    expect(customAgentSignInCommand(['vibe', 'login'], null)).toBe('vibe login')
    expect(customAgentSignInCommand(['vibe', 'login', '-x.y'], null)).toBeNull()
    expect(customAgentSignInCommand(['C:\\a=b\\vibe.cmd', 'login'], 'posix')).toBe(
      `'C:'"\\\\"'a=b'"\\\\"'vibe.cmd' login`
    )
    expect(customAgentSignInCommand(['~/bin/vibe', 'login'], 'posix')).toBe("~/'bin/vibe' login")
    expect(customAgentSignInCommand(['ssh', 'host', '~/bin/vibe', 'login'], 'posix')).toBe(
      "ssh host '~/bin/vibe' login"
    )
    expect(customAgentSignInCommand(['FOO=1', 'BAR=a b', 'vibe'], 'posix')).toBe(
      "FOO=1 BAR='a b' vibe"
    )
    expect(customAgentSignInCommand(['-bad', 'login'], 'posix')).toBeNull()
    expect(customAgentSignInCommand([], 'powershell')).toBeNull()
    expect(customAgentSignInCommand(null, 'powershell')).toBeNull()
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

  it('uses npm.cmd for Gemini installs on Windows so Restricted PowerShell skips npm.ps1', () => {
    expect(agentSessionInstallCommand('gemini', 'win32')).toBe(
      'npm.cmd install -g @google/gemini-cli'
    )
  })
})

const VIBE_WINDOWS_INSTALL =
  'irm https://astral.sh/uv/install.ps1 | iex; & "$env:USERPROFILE/.local/bin/uv.exe" tool install --python 3.12 mistral-vibe'

describe('agentSessionInstallCommand', () => {
  it('wraps a windowsInstallScript URL with irm | iex on win32', () => {
    expect(agentSessionInstallCommand('claude', 'win32')).toBe(
      'powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "irm https://claude.ai/install.ps1 | iex"'
    )
  })

  it('encodes a windowsPowerShellInstallCommand so any Windows shell can run it', () => {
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
