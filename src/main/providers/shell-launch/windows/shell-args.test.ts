import { execFileSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { resolveWindowsShellLaunchArgs } from './shell-args'

vi.mock('../../local-pty/local-pty-shell-ready-wrapper-generation', () => ({
  ensureShellReadyWrappersAt: () => true
}))

const POWERSHELL_ENCODED_COMMAND_ARG_MAX_CHARS = 32_000
const POWERSHELL_STAGED_COMMAND_ARG_MAX_CHARS = 32_000

function decodePowerShellCommand(encodedCommand: string): string {
  return Buffer.from(encodedCommand, 'base64').toString('utf16le')
}

describe('resolveWindowsShellLaunchArgs', () => {
  it.each(['echo ONE\necho TWO', 'echo C:\\'])(
    'delivers cmd.exe startup command %j through stdin instead of /K',
    (command) => {
      const resolved = resolveWindowsShellLaunchArgs(
        'C:\\Windows\\System32\\cmd.exe',
        'C:\\repo',
        'C:\\Users\\alice',
        undefined,
        command
      )
      expect(resolved.startupCommandDeliveredInShellArgs).toBeUndefined()
      expect(resolved.shellArgs).toEqual(['/K', 'chcp 65001 > nul'])
    }
  )

  // Wrapper growth once used up this budget unnoticed, so every PowerShell startup command was typed instead.
  it.each(['powershell.exe', 'pwsh.exe'])(
    'delivers a long prompt from a long folder in %s arguments',
    (exe) => {
      const shellPath = `C:\\${'d'.repeat(260 - 4 - exe.length)}\\${exe}`
      const cwd = `C:\\${'worktree-dir\\'.repeat(19)}`
      const command = `claude '${'Fix the login bug.\n'.repeat(80)}'`
      const resolved = resolveWindowsShellLaunchArgs(shellPath, cwd, cwd, undefined, command)

      expect(resolved.startupCommandDeliveredInShellArgs).toBe(true)
      const script = Buffer.from(resolved.shellArgs.at(-1)!, 'base64').toString('utf16le')
      expect(script.endsWith(`\n${command}`)).toBe(true)
      expect(script).toContain(`Set-Location -LiteralPath '${cwd}'`)
      expect(`"${shellPath}" ${resolved.shellArgs.join(' ')}`.length).toBeLessThan(32_767)
    }
  )

  // Runs the pane's real `cd` step in /bin/sh against a stub `wslpath`; returns where it lands.
  function startPaneIn(dir: string, wslpathScript: string | null): string {
    mkdirSync(join(dir, 'bin'))
    if (wslpathScript !== null) {
      writeFileSync(join(dir, 'bin', 'wslpath'), `#!/bin/sh\n${wslpathScript}\n`)
      chmodSync(join(dir, 'bin', 'wslpath'), 0o755)
    }
    const { shellArgs } = resolveWindowsShellLaunchArgs('wsl.exe', 'C:\\src\\app', 'C:\\', {
      distro: 'Ubuntu'
    })
    const setup = shellArgs.at(-1)!
    const cdStep = setup.slice(0, setup.indexOf(' && export PATH='))
    return execFileSync('/bin/sh', ['-c', `${cdStep} && pwd`], {
      env: {
        PATH: `${join(dir, 'bin')}:/usr/bin:/bin`,
        HOME: join(dir, 'home')
      },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    }).trim()
  }

  it.skipIf(process.platform === 'win32')(
    'starts a WSL pane in the drive mount the distro reports, not a fixed /mnt/',
    () => {
      const dir = realpathSync(mkdtempSync(join(tmpdir(), 'orca-wsl-cwd-')))
      try {
        // A distro with `[automount] root = /` mounts C: at /c, which this folder stands in for.
        mkdirSync(join(dir, 'c', 'src', 'app'), { recursive: true })
        expect(startPaneIn(dir, `echo '${dir}/c/'`)).toBe(`${dir}/c/src/app`)
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    }
  )

  it.skipIf(process.platform === 'win32').each([
    ['is missing', null],
    ['fails', 'exit 1'],
    ['prints nothing', 'exit 0'],
    ['prints a relative path', "echo 'c/'"]
  ])('still starts a WSL pane, in $HOME, when wslpath %s', (_case, wslpathScript) => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'orca-wsl-cwd-')))
    try {
      // `[automount] enabled = false` or an old WSL, with no /mnt/c either.
      mkdirSync(join(dir, 'home'))
      expect(startPaneIn(dir, wslpathScript)).toBe(join(dir, 'home'))
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('resolveWindowsShellLaunchArgs PowerShell staging', () => {
  it('stages a startup command whose encoded form exceeds the launch budget', () => {
    const startupCommand = `orca ${'x'.repeat(22_000)}`
    expect(Buffer.from(startupCommand, 'utf16le').toString('base64').length).toBeGreaterThan(
      POWERSHELL_ENCODED_COMMAND_ARG_MAX_CHARS
    )

    const result = resolveWindowsShellLaunchArgs(
      'powershell.exe',
      'C:\\Users\\alice',
      'C:\\Users\\alice',
      undefined,
      startupCommand
    )

    expect(result.startupCommandDeliveredInShellArgs).toBe(true)
    const staging = result.startupCommandStaging!
    expect(existsSync(staging.scriptPath)).toBe(true)
    expect(readFileSync(staging.scriptPath, 'utf8')).toBe(startupCommand)
    const encodedCommand = result.shellArgs[3]!
    expect(encodedCommand.length).toBeLessThanOrEqual(POWERSHELL_STAGED_COMMAND_ARG_MAX_CHARS)
    const decoded = decodePowerShellCommand(encodedCommand)
    expect(decoded).not.toContain(startupCommand)
    expect(decoded).toContain('Get-Content -LiteralPath $__orcaStartupPath -Raw -Encoding UTF8')

    staging.cleanup()
    expect(existsSync(staging.directoryPath)).toBe(false)
  })

  it('keeps a startup command inline when its encoded launch fits', () => {
    const result = resolveWindowsShellLaunchArgs(
      'powershell.exe',
      'C:\\Users\\alice',
      'C:\\Users\\alice',
      undefined,
      'orca --version'
    )

    expect(result.startupCommandDeliveredInShellArgs).toBe(true)
    expect(result.startupCommandStaging).toBeUndefined()
    expect(decodePowerShellCommand(result.shellArgs[3]!)).toContain('orca --version')
  })
})
