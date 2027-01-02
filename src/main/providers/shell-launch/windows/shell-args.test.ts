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
        '(chcp | findstr /r /c:\\^<932\\^> /c:\\^<936\\^> /c:\\^<949\\^> /c:\\^<950\\^> > nul && (chcp 65001 > nul & (<nul set /p=\x1b[2J\x1b[H) & ver > nul) || chcp 65001 > nul)'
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

  it('clears the viewport without erasing scrollback only when Git Bash leaves a CJK code page', () => {
    const resolved = resolveWindowsShellLaunchArgs(
      'C:\\Program Files\\Git\\bin\\bash.exe',
      'C:\\repo',
      'C:\\Users\\alice'
    )
    expect(resolved.shellArgs[0]).toBe('-c')
    const script = resolved.shellArgs[1]
    expect(script).toMatch(
      /^cp=\$\(chcp\.com 2>\/dev\/null\); case "\$\{cp\/\/\[!0-9\]\/\}" in 65001\) ;; 932\|936\|949\|950\) chcp\.com 65001 >\/dev\/null 2>&1; printf '\\033\[2J\\033\[H' ;; \*\) chcp\.com 65001 >\/dev\/null 2>&1 ;; esac; exec "\$BASH" /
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

// Needs real cmd.exe parsing for findstr gating, <nul set /p, parentheses, and ERRORLEVEL reset.
it.runIf(process.platform === 'win32')(
  'clears the viewport in real cmd.exe only for CJK code pages while preserving non-CJK output',
  () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'cmd-chcp-gate-')))
    try {
      const chcpStub = join(root, 'chcp.cmd')
      const logFile = join(root, 'chcp.log')
      const env = { ...process.env, PATH: `${root};${process.env.PATH ?? ''}` }
      const withCommand = resolveWindowsShellLaunchArgs(
        'C:\\Windows\\System32\\cmd.exe',
        'C:\\repo',
        'C:\\Users\\alice',
        undefined,
        'echo READY'
      )

      // Non-CJK (437) and substring-overlap (54936): switch to 65001 without clearing prior output.
      for (const codePage of ['437', '54936']) {
        rmSync(logFile, { force: true })
        writeFileSync(
          chcpStub,
          `@echo off\r\nif "%~1"=="" (echo Active code page: ${codePage}) else (>>"${logFile}" echo %~1)\r\n`
        )
        const nonCjkRun = spawnSync(
          'C:\\Windows\\System32\\cmd.exe',
          ['/D', '/C', `echo BANNER& ${withCommand.shellArgs[1]}`],
          { env, encoding: 'utf8' }
        )
        expect({
          codePage,
          status: nonCjkRun.status,
          stdout: nonCjkRun.stdout,
          stderr: nonCjkRun.stderr,
          chcpCalls: readFileSync(logFile, 'utf8').trim().split(/\r?\n/)
        }).toEqual({
          codePage,
          status: 0,
          stdout: 'BANNER\r\nREADY\r\n',
          stderr: '',
          chcpCalls: ['65001']
        })
      }

      // CJK (949): clears viewport without CSI 3 J, no trailing space, single chcp 65001, ERRORLEVEL=0.
      rmSync(logFile, { force: true })
      writeFileSync(
        chcpStub,
        `@echo off\r\nif "%~1"=="" (echo Active code page: 949) else (>>"${logFile}" echo %~1)\r\n`
      )
      const cjkRun = spawnSync(
        'C:\\Windows\\System32\\cmd.exe',
        ['/D', '/C', withCommand.shellArgs[1]],
        { env, encoding: 'utf8' }
      )
      expect({
        status: cjkRun.status,
        stdout: cjkRun.stdout,
        stderr: cjkRun.stderr,
        chcpCalls: readFileSync(logFile, 'utf8').trim().split(/\r?\n/)
      }).toEqual({
        status: 0,
        stdout: '\x1b[2J\x1b[HREADY\r\n',
        stderr: '',
        chcpCalls: ['65001']
      })
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }
)
