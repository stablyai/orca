import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { runPowerShellAgentCommands } from './powershell-agent-exit.test-fixture'
import { resolveWindowsShellLaunchArgs } from './shell-args'
import { buildWslPaneCdCommand } from './wsl-pane-cd-command'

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
      expect(resolved.shellArgs).toEqual([
        '/K',
        'chcp 65001 > nul & (<nul set /p=\x1b[2J\x1b[H) & ver > nul'
      ])
    }
  )

  it.runIf(process.platform === 'win32')(
    'reports wrapped exits once without changing the next command’s status',
    () => {
      const output = runPowerShellAgentCommands(
        'claude 130',
        'omp 7',
        'cmd /d /c exit 9',
        'cmd /d /c exit 0',
        '$lock = [IO.File]::Open("$PWD\\claude.exe", "CreateNew"); try { claude 2>$null } finally { $lock.Dispose() }'
      )
      expect(output.match(/133;D;-?\d+/g)).toEqual([
        '133;D;130',
        '133;D;7',
        '133;D;1',
        '133;D;0',
        '133;D;1'
      ])
    }
  )

  it('clears the ConPTY viewport without erasing scrollback after chcp.com 65001 in Git Bash', () => {
    const resolved = resolveWindowsShellLaunchArgs(
      'C:\\Program Files\\Git\\bin\\bash.exe',
      'C:\\repo',
      'C:\\Users\\alice'
    )
    expect(resolved.shellArgs[0]).toBe('-c')
    const script = resolved.shellArgs[1]
    expect(script).toMatch(
      /^chcp\.com 65001 >\/dev\/null 2>&1; printf '\\033\[2J\\033\[H'; exec "\$BASH" /
    )
    expect(script).not.toContain('3J')
  })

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
})

// Needs the kernel's own mount table.
it.runIf(process.platform === 'linux')(
  "opens a WSL pane at home when the distro's own folder sits where the drive folder should be",
  () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'wsl-pane-cd-')))
    try {
      for (const folder of ['bin', 'home', 'q/project']) {
        mkdirSync(join(root, folder), { recursive: true })
      }
      writeFileSync(join(root, 'bin/wslpath'), `#!/bin/sh\necho '${root}/q/'\n`)
      chmodSync(join(root, 'bin/wslpath'), 0o755)
      const { stdout, stderr } = spawnSync(
        'sh',
        ['-c', `${buildWslPaneCdCommand('Q:\\project')} && pwd`],
        { env: { PATH: `${root}/bin:/usr/bin:/bin`, HOME: `${root}/home` }, encoding: 'utf8' }
      )
      expect(stdout.trim()).toBe(`${root}/home`)
      expect(stderr).toContain(`did not open ${root}/q/project`)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }
)

// The kernel writes such a folder as `Team\0402024\134new`.
it.runIf(process.platform === 'linux')(
  'opens a WSL pane on a share whose mount folder has a space or a backslash in its name',
  () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'wsl-pane-cd-')))
    try {
      const share = join(root, 'Team 2024\\new')
      for (const folder of [join(root, 'bin'), join(root, 'home'), join(share, 'project')]) {
        mkdirSync(folder, { recursive: true })
      }
      symlinkSync(share, join(root, 'q'))
      writeFileSync(join(root, 'bin/wslpath'), `#!/bin/sh\necho '${root}/q/'\n`)
      chmodSync(join(root, 'bin/wslpath'), 0o755)
      // A real mount needs root: every mount here is shown as the share.
      const mounts = readFileSync('/proc/self/mountinfo', 'utf8').replace(
        /^(\S+ \S+ \S+ \S+) .*$/gm,
        (_line, ids: string) => `${ids} ${root}/Team\\0402024\\134new rw - cifs //server/share rw`
      )
      writeFileSync(join(root, 'mountinfo'), mounts)
      const command = buildWslPaneCdCommand('Q:\\project').replace(
        '/proc/self/mountinfo',
        `${root}/mountinfo`
      )
      const { stdout, stderr } = spawnSync('sh', ['-c', `${command} && pwd`], {
        env: { PATH: `${root}/bin:/usr/bin:/bin`, HOME: `${root}/home` },
        encoding: 'utf8'
      })
      expect({ stdout: stdout.trim(), stderr }).toEqual({ stdout: `${root}/q/project`, stderr: '' })
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }
)

// Needs real cmd.exe parsing for <nul set /p, parentheses, and ERRORLEVEL reset.
it.runIf(process.platform === 'win32')(
  'clears the viewport without CSI 3 J, trailing space, or nonzero ERRORLEVEL in real cmd.exe',
  () => {
    const bare = resolveWindowsShellLaunchArgs(
      'C:\\Windows\\System32\\cmd.exe',
      'C:\\repo',
      'C:\\Users\\alice'
    )
    const bareRun = spawnSync('C:\\Windows\\System32\\cmd.exe', ['/D', '/C', bare.shellArgs[1]], {
      encoding: 'utf8'
    })
    expect({
      status: bareRun.status,
      stdout: bareRun.stdout,
      stderr: bareRun.stderr
    }).toEqual({
      status: 0,
      stdout: '\x1b[2J\x1b[H',
      stderr: ''
    })

    const withCommand = resolveWindowsShellLaunchArgs(
      'C:\\Windows\\System32\\cmd.exe',
      'C:\\repo',
      'C:\\Users\\alice',
      undefined,
      'echo READY'
    )
    const cmdRun = spawnSync(
      'C:\\Windows\\System32\\cmd.exe',
      ['/D', '/C', withCommand.shellArgs[1]],
      { encoding: 'utf8' }
    )
    expect({
      status: cmdRun.status,
      stdout: cmdRun.stdout,
      stderr: cmdRun.stderr
    }).toEqual({
      status: 0,
      stdout: '\x1b[2J\x1b[HREADY\r\n',
      stderr: ''
    })
  }
)
