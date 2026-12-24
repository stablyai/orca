import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { resolveWindowsShellLaunchArgs } from './shell-args'

vi.mock('../../local-pty/local-pty-shell-ready-wrapper-generation', () => ({
  ensureShellReadyWrappersAt: () => true
}))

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
  function startPaneIn(dir: string, wslpathScript: string | null, requireWslCwd = false): string {
    mkdirSync(join(dir, 'bin'))
    if (wslpathScript !== null) {
      writeFileSync(join(dir, 'bin', 'wslpath'), `#!/bin/sh\n${wslpathScript}\n`)
      chmodSync(join(dir, 'bin', 'wslpath'), 0o755)
    }
    const { shellArgs } = resolveWindowsShellLaunchArgs(
      'wsl.exe',
      'C:\\src\\app',
      'C:\\',
      { distro: 'Ubuntu' },
      undefined,
      undefined,
      requireWslCwd
    )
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

  it.skipIf(process.platform === 'win32')(
    'refuses an automation cwd missing in the WSL guest',
    () => {
      const dir = realpathSync(mkdtempSync(join(tmpdir(), 'orca-wsl-automation-cwd-')))
      try {
        mkdirSync(join(dir, 'home'))
        expect(() => startPaneIn(dir, 'exit 1', true)).toThrow()
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    }
  )
})
