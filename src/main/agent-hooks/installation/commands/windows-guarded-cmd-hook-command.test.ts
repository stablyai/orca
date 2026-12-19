import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { runProcessSync } from '@orca/process-host'
import {
  buildWindowsGuardedCmdHookCommand,
  parseWindowsGuardedCmdHookCommand,
  shouldRepairOrphanedWindowsHookCommand,
  wrapWindowsGuardedBatchHookCommand
} from './windows-guarded-cmd-hook-command'
import { createManagedCommandMatcher } from './managed-hook-command-matching'
import { wrapWindowsHookCommand } from './windows-hook-command'

const ENV = { SystemRoot: 'C:\\Windows' }

function decodeEncodedPowerShell(command: string): string {
  const match = command.match(/-EncodedCommand\s+([A-Za-z0-9+/=]+)$/i)
  expect(match).not.toBeNull()
  return Buffer.from(match![1], 'base64').toString('utf16le')
}

describe('Windows guarded cmd.exe batch hook command', () => {
  it('wraps cmd-safe drive paths with an existence guard and round-trips through ownership parsing', () => {
    const preToolPath = 'C:\\Users\\Alice_1\\.orca\\agent-hooks\\antigravity-pre-tool-use.cmd'
    const stopPath = 'D:\\Users\\RUN~1\\.orca\\agent-hooks\\antigravity-stop.cmd'

    const silent = buildWindowsGuardedCmdHookCommand(preToolPath, { env: ENV })
    expect(silent).toBe(
      `C:\\Windows\\System32\\cmd.exe /d /v:off /c "if exist ${preToolPath} (call ${preToolPath} 2>nul || exit /b 0)"`
    )
    expect(parseWindowsGuardedCmdHookCommand(silent!)).toBe(preToolPath)
    expect(shouldRepairOrphanedWindowsHookCommand(silent!)).toBe(false)
    expect(createManagedCommandMatcher('antigravity-pre-tool-use.cmd')(silent!)).toBe(true)

    const withFallback = buildWindowsGuardedCmdHookCommand(stopPath, {
      fallbackJsonObject: true,
      env: ENV
    })
    expect(withFallback).toBe(
      `C:\\Windows\\System32\\cmd.exe /d /v:off /c "if exist ${stopPath} (call ${stopPath} 2>nul || exit /b 0) else (echo {})"`
    )
    expect(parseWindowsGuardedCmdHookCommand(withFallback!)).toBe(stopPath)
    expect(shouldRepairOrphanedWindowsHookCommand(withFallback!)).toBe(false)
    expect(createManagedCommandMatcher('antigravity-stop.cmd')(withFallback!)).toBe(true)

    // Nonstandard spaced/unsafe SystemRoot refuses cmd fast path rather than hardcoding C:\Windows.
    expect(
      buildWindowsGuardedCmdHookCommand(preToolPath, { env: { SystemRoot: 'D:\\Custom Windows' } })
    ).toBeNull()
  })

  it('refuses paths cmd.exe cannot carry safely and falls back to encoded PowerShell with Test-Path, fallback stdout, and open-stdin safety', () => {
    const unsafePaths = [
      'C:\\Users\\Jane Doe\\.orca\\agent-hooks\\antigravity-pre-tool-use.cmd',
      'C:\\Users\\Zoë\\.orca\\agent-hooks\\antigravity-pre-tool-use.cmd',
      'C:\\Users\\a&calc\\.orca\\agent-hooks\\antigravity-pre-tool-use.cmd',
      'C:\\Users\\a|b\\.orca\\agent-hooks\\antigravity-pre-tool-use.cmd',
      'C:\\Users\\a^b\\.orca\\agent-hooks\\antigravity-pre-tool-use.cmd',
      'C:\\Users\\a(b)\\.orca\\agent-hooks\\antigravity-pre-tool-use.cmd',
      'C:\\Users\\%USERNAME%\\.orca\\agent-hooks\\antigravity-pre-tool-use.cmd',
      'C:\\Users\\a!b\\.orca\\agent-hooks\\antigravity-pre-tool-use.cmd',
      'C:\\Users\\a"b\\.orca\\agent-hooks\\antigravity-pre-tool-use.cmd',
      "C:\\Users\\O'Neil\\.orca\\agent-hooks\\antigravity-pre-tool-use.cmd",
      'C:\\Users\\$env\\.orca\\agent-hooks\\antigravity-pre-tool-use.cmd',
      '\\\\server\\share\\dev\\.orca\\agent-hooks\\antigravity-pre-tool-use.cmd',
      'C:\\\\Users\\Alice\\.orca\\agent-hooks\\antigravity-pre-tool-use.cmd',
      'C:\\Users\\Alice:ads\\.orca\\agent-hooks\\antigravity-pre-tool-use.cmd'
    ]
    const matchesPreTool = createManagedCommandMatcher('antigravity-pre-tool-use.cmd')
    for (const unsafePath of unsafePaths) {
      expect(buildWindowsGuardedCmdHookCommand(unsafePath, { env: ENV }), unsafePath).toBeNull()
      const wrapped = wrapWindowsGuardedBatchHookCommand(unsafePath, {
        stdinMayStayOpen: true,
        env: ENV
      })
      expect(wrapped, unsafePath).toContain('-EncodedCommand ')
      expect(shouldRepairOrphanedWindowsHookCommand(wrapped), unsafePath).toBe(false)
      expect(matchesPreTool(wrapped), unsafePath).toBe(true)
      const decoded = decodeEncodedPowerShell(wrapped)
      expect(decoded, unsafePath).toContain('Test-Path -LiteralPath')
      expect(decoded, unsafePath).not.toContain('Write-Output')
      expect(decoded, unsafePath).not.toContain('ReadToEnd')
    }
    expect(
      buildWindowsGuardedCmdHookCommand(
        'C:\\Users\\Alice\\.orca\\agent-hooks\\antigravity-pre-tool-use.cmd\\',
        { env: ENV }
      )
    ).toBeNull()

    const stopWrapped = wrapWindowsGuardedBatchHookCommand(
      'C:\\Users\\Jane Doe\\.orca\\agent-hooks\\antigravity-stop.cmd',
      { fallbackStdout: '{"decision":""}', stdinMayStayOpen: true, env: ENV }
    )
    expect(createManagedCommandMatcher('antigravity-stop.cmd')(stopWrapped)).toBe(true)
    const decodedStop = decodeEncodedPowerShell(stopWrapped)
    expect(decodedStop).toContain('Write-Output \'{"decision":""}\'')
    expect(decodedStop).not.toContain('ReadToEnd')

    // Legacy PowerShell launcher with ReadToEnd() is flagged for orphan repair.
    const legacyReadToEnd = wrapWindowsHookCommand(
      'C:\\Users\\Jane Doe\\.orca\\agent-hooks\\antigravity-pre-tool-use.cmd'
    )
    expect(shouldRepairOrphanedWindowsHookCommand(legacyReadToEnd)).toBe(true)
    expect(shouldRepairOrphanedWindowsHookCommand('C:/team/agent-hooks/antigravity-stop.cmd')).toBe(
      false
    )
  })

  it('handles spaced SystemRoot PowerShell launchers and still recognizes legacy forms', () => {
    const previousRoot = process.env.SystemRoot
    process.env.SystemRoot = 'D:\\Custom Windows'
    try {
      const wrapped = wrapWindowsGuardedBatchHookCommand(
        'C:\\Users\\Jane Doe\\.orca\\agent-hooks\\antigravity-stop.cmd',
        { fallbackStdout: '{"decision":""}', stdinMayStayOpen: true }
      )
      expect(wrapped).toMatch(
        /^D:\/Custom" "Windows\/System32\/WindowsPowerShell\/v1\.0\/powershell\.exe -NoProfile -EncodedCommand /
      )
      const matchesStop = createManagedCommandMatcher('antigravity-stop.cmd')
      expect(matchesStop(wrapped)).toBe(true)
      // Legacy unquoted and whole-quoted spaced SystemRoot forms must still match for cleanup.
      const legacyUnquoted = wrapped.replace(
        /^.+? -NoProfile/,
        'D:/Custom Windows/System32/WindowsPowerShell/v1.0/powershell.exe -NoProfile'
      )
      expect(matchesStop(legacyUnquoted)).toBe(true)
      const legacyQuoted = wrapped.replace(
        /^.+? -NoProfile/,
        '"D:/Custom Windows/System32/WindowsPowerShell/v1.0/powershell.exe" -NoProfile'
      )
      expect(matchesStop(legacyQuoted)).toBe(true)
    } finally {
      if (previousRoot === undefined) {
        delete process.env.SystemRoot
      } else {
        process.env.SystemRoot = previousRoot
      }
    }
  })

  it('recognizes embedded-quoted launcher metacharacters and rejects launcher substitutions', () => {
    const previousRoot = process.env.SystemRoot
    const stopPath = 'C:\\Users\\Jane Doe\\.orca\\agent-hooks\\antigravity-stop.cmd'
    const matchesStop = createManagedCommandMatcher('antigravity-stop.cmd')
    try {
      for (const [root, prefix] of [
        ['D:\\Tools&X', 'D:/Tools"&"X/System32/WindowsPowerShell/v1.0/powershell.exe'],
        ['D:\\Tools$X', 'D:/Tools"$"X/System32/WindowsPowerShell/v1.0/powershell.exe']
      ]) {
        process.env.SystemRoot = root!
        const wrapped = wrapWindowsGuardedBatchHookCommand(stopPath, {
          fallbackStdout: '{"decision":""}',
          stdinMayStayOpen: true
        })
        expect(wrapped.startsWith(`${prefix} -NoProfile -EncodedCommand `)).toBe(true)
        expect(matchesStop(wrapped)).toBe(true)
        const tampered = wrapped.replace(
          /^.+? -NoProfile/,
          'C:/Windows"$(printf user >audit.txt)"/System32/WindowsPowerShell/v1.0/powershell.exe -NoProfile'
        )
        expect(matchesStop(tampered)).toBe(false)
      }
    } finally {
      if (previousRoot === undefined) {
        delete process.env.SystemRoot
      } else {
        process.env.SystemRoot = previousRoot
      }
    }
  })

  it('rejects relative, non-.orca, non-System32, tampered, or composite guarded cmd.exe commands during ownership matching', () => {
    const path = 'C:\\Users\\Alice\\.orca\\agent-hooks\\antigravity-pre-tool-use.cmd'
    const valid = buildWindowsGuardedCmdHookCommand(path, { env: ENV })!
    const matchesPreTool = createManagedCommandMatcher('antigravity-pre-tool-use.cmd')
    const matchesStop = createManagedCommandMatcher('antigravity-stop.cmd')

    expect(matchesPreTool(`${valid} & echo user`)).toBe(false)
    expect(
      matchesPreTool(
        `C:\\Windows\\System32\\cmd.exe /d /v:off /c "if exist ${path} (call C:\\Users\\Alice\\custom.cmd 2>nul || exit /b 0)"`
      )
    ).toBe(false)
    expect(
      matchesPreTool(
        `C:\\Windows\\System32\\cmd.exe /d /v:off /c "if exist ${path} (call ${path} 2>nul || exit /b 0) else (echo custom)"`
      )
    ).toBe(false)
    expect(
      matchesPreTool(
        `C:\\Windows\\System32\\cmd.exe /d /v:off /c "if exist C:\\Users\\a&b\\.orca\\agent-hooks\\antigravity-pre-tool-use.cmd (call C:\\Users\\a&b\\.orca\\agent-hooks\\antigravity-pre-tool-use.cmd 2>nul || exit /b 0)"`
      )
    ).toBe(false)
    // User-owned relative, non-.orca, or non-System32 launchers must never be matched or deleted.
    expect(
      matchesStop(
        'C:\\Windows\\System32\\cmd.exe /d /v:off /c "if exist team\\agent-hooks\\antigravity-stop.cmd (call team\\agent-hooks\\antigravity-stop.cmd 2>nul || exit /b 0) else (echo {})"'
      )
    ).toBe(false)
    expect(
      matchesStop(
        'C:\\Windows\\System32\\cmd.exe /d /v:off /c "if exist C:\\Users\\Alice\\team\\agent-hooks\\antigravity-stop.cmd (call C:\\Users\\Alice\\team\\agent-hooks\\antigravity-stop.cmd 2>nul || exit /b 0) else (echo {})"'
      )
    ).toBe(false)
    expect(
      matchesPreTool(`cmd.exe /d /v:off /c "if exist ${path} (call ${path} 2>nul || exit /b 0)"`)
    ).toBe(false)
    expect(
      matchesPreTool(
        `C:\\Tools\\cmd.exe /d /v:off /c "if exist ${path} (call ${path} 2>nul || exit /b 0)"`
      )
    ).toBe(false)
  })

  it.skipIf(process.platform !== 'win32')(
    'exits 0 with expected fallback when missing and executes the wrapper when present under real cmd.exe',
    () => {
      const dir = mkdtempSync(join(tmpdir(), 'orca-guarded-cmd-'))
      try {
        const hooksDir = join(dir, '.orca', 'agent-hooks')
        const preToolPath = join(hooksDir, 'antigravity-pre-tool-use.cmd')
        const stopPath = join(hooksDir, 'antigravity-stop.cmd')

        const preToolCmd = wrapWindowsGuardedBatchHookCommand(preToolPath, {
          stdinMayStayOpen: true
        })
        const stopCmd = wrapWindowsGuardedBatchHookCommand(stopPath, {
          fallbackStdout: '{"decision":""}',
          stdinMayStayOpen: true
        })

        // Match Antigravity's Windows cmd /c verbatim command dispatch (no libuv quote escaping).
        const runViaCmd = (command: string) =>
          runProcessSync({
            program: join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'cmd.exe'),
            args: ['/d', '/c', command],
            windowsVerbatimArguments: true,
            timeoutMs: 5000
          })

        // Missing scripts must fail open with exit 0 and no stderr.
        const missingPreTool = runViaCmd(preToolCmd)
        expect(missingPreTool).toMatchObject({ code: 0, stdout: '', stderr: '', timedOut: false })

        const missingStop = runViaCmd(stopCmd)
        expect(missingStop.code).toBe(0)
        expect(missingStop.stderr).toBe('')
        expect(missingStop.timedOut).toBe(false)
        expect(JSON.parse(missingStop.stdout.trim())).toEqual(
          preToolCmd.includes('-EncodedCommand') ? { decision: '' } : {}
        )

        // Present scripts execute and return their output.
        mkdirSync(hooksDir, { recursive: true })
        writeFileSync(preToolPath, '@echo off\r\nexit /b 0\r\n')
        writeFileSync(stopPath, '@echo off\r\necho {"decision":""}\r\nexit /b 0\r\n')

        const presentPreTool = runViaCmd(preToolCmd)
        expect(presentPreTool).toMatchObject({ code: 0, stdout: '', stderr: '', timedOut: false })

        const presentStop = runViaCmd(stopCmd)
        expect(presentStop.code).toBe(0)
        expect(presentStop.stderr).toBe('')
        expect(presentStop.stdout.trim()).toBe('{"decision":""}')
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    }
  )
})
