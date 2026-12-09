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

  // Runs the pane's real `cd` step in /bin/sh against a stub `wslpath`; returns where it lands.
  function startPaneIn(
    dir: string,
    wslpathScript: string | null,
    cwd = 'C:\\src\\app',
    startupCommand?: string
  ): string {
    mkdirSync(join(dir, 'bin'))
    if (wslpathScript !== null) {
      writeFileSync(join(dir, 'bin', 'wslpath'), `#!/bin/sh\n${wslpathScript}\n`)
      chmodSync(join(dir, 'bin', 'wslpath'), 0o755)
    }
    const { shellArgs } = resolveWindowsShellLaunchArgs(
      'wsl.exe',
      cwd,
      'C:\\',
      { distro: 'Ubuntu' },
      startupCommand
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
    'does not start an agent at a drive root the WSL distro cannot open',
    () => {
      const dir = realpathSync(mkdtempSync(join(tmpdir(), 'orca-wsl-cwd-')))
      try {
        // The agent would otherwise run in $HOME, or in / when $HOME is gone too.
        mkdirSync(join(dir, 'home'))
        expect(() => startPaneIn(dir, 'exit 1', 'D:\\', 'claude')).toThrow()
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    }
  )

  it.skipIf(process.platform === 'win32').each([
    ['a plain shell at the drive root', 'D:\\', undefined],
    ['an agent in a folder on the drive', 'D:\\project', 'claude']
  ])('keeps the $HOME fallback for %s', (_case, cwd, startupCommand) => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'orca-wsl-cwd-')))
    try {
      mkdirSync(join(dir, 'home'))
      expect(startPaneIn(dir, 'exit 1', cwd, startupCommand)).toBe(join(dir, 'home'))
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
