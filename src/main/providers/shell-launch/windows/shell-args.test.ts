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

  it.skipIf(process.platform === 'win32')(
    'starts a WSL pane in the drive mount the distro reports, not a fixed /mnt/',
    () => {
      const dir = realpathSync(mkdtempSync(join(tmpdir(), 'orca-wsl-cwd-')))
      try {
        // A distro with `[automount] root = /` mounts C: at /c, which this folder stands in for.
        mkdirSync(join(dir, 'c', 'src', 'app'), { recursive: true })
        mkdirSync(join(dir, 'bin'))
        writeFileSync(join(dir, 'bin', 'wslpath'), `#!/bin/sh\necho '${dir}/c/'\n`)
        chmodSync(join(dir, 'bin', 'wslpath'), 0o755)

        const { shellArgs } = resolveWindowsShellLaunchArgs('wsl.exe', 'C:\\src\\app', 'C:\\', {
          distro: 'Ubuntu'
        })
        const setup = shellArgs.at(-1)!
        const cdStep = setup.slice(0, setup.indexOf(' && export PATH='))
        const pwd = execFileSync('/bin/sh', ['-c', `${cdStep} && pwd`], {
          env: { PATH: `${join(dir, 'bin')}:/usr/bin:/bin` },
          encoding: 'utf8'
        })
        expect(pwd.trim()).toBe(`${dir}/c/src/app`)
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    }
  )
})
