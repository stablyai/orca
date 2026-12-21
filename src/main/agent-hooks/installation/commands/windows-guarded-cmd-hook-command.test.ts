import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { runProcessSync } from '@orca/process-host'
import {
  buildWindowsGuardedCmdHookCommand,
  parseWindowsGuardedCmdHookCommand,
  parseWindowsGuardedCmdHookCommandDetails,
  shouldRepairOrphanedWindowsHookCommand,
  wrapWindowsGuardedBatchHookCommand
} from './windows-guarded-cmd-hook-command'
import { createManagedCommandMatcher } from './managed-hook-command-matching'
import { wrapWindowsHookCommand } from './windows-hook-command'
import { getAntigravityManagedCommand } from '../../../antigravity/hook-command'
import { ANTIGRAVITY_EVENTS } from '../../../antigravity/hook-events'

const ENV = { SystemRoot: 'C:\\Windows' }

function decodeEncodedPowerShell(command: string): string {
  const match = command.match(/-EncodedCommand\s+([A-Za-z0-9+/=]+)$/i)
  expect(match).not.toBeNull()
  return Buffer.from(match![1], 'base64').toString('utf16le')
}

describe('Windows guarded cmd.exe batch hook command', () => {
  it('wraps cmd-safe drive paths with pane and existence guards across unquoted, quoted, and argv forms', () => {
    const preToolPath = 'C:\\Users\\Alice_1\\.orca\\agent-hooks\\antigravity-pre-tool-use.cmd'
    const stopPath = 'D:\\Users\\RUN~1\\.orca\\agent-hooks\\antigravity-stop.cmd'
    const copilotPath = 'C:\\Users\\Alice_1\\.orca\\agent-hooks\\copilot-hook.cmd'
    const jcodePath = 'C:\\Users\\Alice_1\\.orca\\agent-hooks\\jcode-hook.cmd'

    const silent = buildWindowsGuardedCmdHookCommand(preToolPath, { env: ENV })
    expect(silent).toBe(
      `C:\\Windows\\System32\\cmd.exe /d /v:off /c (if not defined ORCA_PANE_KEY if not defined ORCA_AGENT_PANE exit 0) ^& if exist ${preToolPath} (call ${preToolPath} 2^>nul ^|^| exit /b 0)`
    )
    expect(parseWindowsGuardedCmdHookCommand(silent!)).toBe(preToolPath)
    expect(shouldRepairOrphanedWindowsHookCommand(silent!)).toBe(false)
    expect(createManagedCommandMatcher('antigravity-pre-tool-use.cmd')(silent!)).toBe(true)

    const withFallback = buildWindowsGuardedCmdHookCommand(stopPath, {
      fallbackJsonObject: true,
      env: ENV
    })
    expect(withFallback).toBe(
      `C:\\Windows\\System32\\cmd.exe /d /v:off /c (if not defined ORCA_PANE_KEY if not defined ORCA_AGENT_PANE (echo {}^& exit 0)) ^& if exist ${stopPath} (call ${stopPath} 2^>nul ^|^| exit /b 0) else (echo {})`
    )
    expect(parseWindowsGuardedCmdHookCommand(withFallback!)).toBe(stopPath)
    expect(shouldRepairOrphanedWindowsHookCommand(withFallback!)).toBe(false)
    expect(createManagedCommandMatcher('antigravity-stop.cmd')(withFallback!)).toBe(true)

    // Quoted PowerShell/cmd form with fixed event argument (Copilot) and exact {} fallback.
    const quotedWithArg = buildWindowsGuardedCmdHookCommand(copilotPath, {
      quoting: 'quoted',
      args: ['SessionStart'],
      fallbackStdout: '{}',
      env: ENV
    })
    expect(quotedWithArg).toBe(
      `C:\\Windows\\System32\\cmd.exe /d /v:off /c "(if not defined ORCA_PANE_KEY if not defined ORCA_AGENT_PANE (echo {}& exit 0)) & if exist ${copilotPath} (call ${copilotPath} SessionStart 2>nul || exit /b 0) else (echo {})"`
    )
    expect(parseWindowsGuardedCmdHookCommandDetails(quotedWithArg!)).toEqual({
      scriptPath: copilotPath,
      args: ['SessionStart'],
      quoting: 'quoted',
      hasPaneGuard: true,
      hasFallback: true
    })
    expect(createManagedCommandMatcher('copilot-hook.cmd')(quotedWithArg!)).toBe(true)

    // Non-`{}` exact replies (Cursor beforeSubmitPrompt, Antigravity Stop) refuse cmd fast path so
    // they emit the exact quoted JSON via encoded PowerShell without breaking Go cmd /c quoting.
    expect(
      buildWindowsGuardedCmdHookCommand(stopPath, {
        fallbackStdout: '{"continue":true}',
        env: ENV
      })
    ).toBeNull()
    expect(
      buildWindowsGuardedCmdHookCommand(stopPath, {
        fallbackStdout: '{"decision":""}',
        env: ENV
      })
    ).toBeNull()
    const safeStopWrapped = wrapWindowsGuardedBatchHookCommand(stopPath, {
      fallbackStdout: '{"decision":""}',
      stdinMayStayOpen: true,
      env: ENV
    })
    expect(safeStopWrapped).toMatch(
      /^C:\/Windows\/System32\/WindowsPowerShell\/v1\.0\/powershell\.exe -NoProfile -EncodedCommand /
    )
    expect(safeStopWrapped).not.toContain('"')
    const decodedSafeStop = decodeEncodedPowerShell(safeStopWrapped)
    expect(decodedSafeStop).toContain(
      `if (-not ($env:ORCA_PANE_KEY -or $env:ORCA_AGENT_PANE)) { Write-Output '{"decision":""}'; exit 0 };`
    )
    expect(decodedSafeStop).toContain(`Write-Output '{"decision":""}'; exit 0`)
    expect(createManagedCommandMatcher('antigravity-stop.cmd')(safeStopWrapped)).toBe(true)
    expect(shouldRepairOrphanedWindowsHookCommand(safeStopWrapped)).toBe(false)

    // Prove getAntigravityManagedCommand directly on Windows Stop with SystemRoot=C:\Windows.
    const hostPlatform = Object.getOwnPropertyDescriptor(process, 'platform')
    const prevSystemRoot = process.env.SystemRoot
    Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
    process.env.SystemRoot = 'C:\\Windows'
    try {
      const stopEvent = ANTIGRAVITY_EVENTS.find((e) => e.eventName === 'Stop')!
      const agyWinStop = getAntigravityManagedCommand(
        'C:\\Users\\dev\\.orca\\agent-hooks\\antigravity-hook.cmd',
        stopEvent
      )
      expect(agyWinStop).toMatch(
        /^C:\/Windows\/System32\/WindowsPowerShell\/v1\.0\/powershell\.exe -NoProfile -EncodedCommand /
      )
      expect(agyWinStop).not.toContain('"')
      const decodedAgyStop = decodeEncodedPowerShell(agyWinStop)
      expect(decodedAgyStop).toContain(
        `if (-not ($env:ORCA_PANE_KEY -or $env:ORCA_AGENT_PANE)) { Write-Output '{"decision":""}'; exit 0 };`
      )
      expect(decodedAgyStop).toContain(`Write-Output '{"decision":""}'; exit 0`)
    } finally {
      if (hostPlatform) {
        Object.defineProperty(process, 'platform', hostPlatform)
      }
      if (prevSystemRoot === undefined) {
        delete process.env.SystemRoot
      } else {
        process.env.SystemRoot = prevSystemRoot
      }
    }

    // Argv-tokenized form for JCode (forward-slash exe + single-quoted /c argument).
    const argvCmd = buildWindowsGuardedCmdHookCommand(jcodePath, { quoting: 'argv', env: ENV })
    expect(argvCmd).toBe(
      `C:/Windows/System32/cmd.exe /d /v:off /c '(if not defined ORCA_PANE_KEY if not defined ORCA_AGENT_PANE exit 0) & if exist ${jcodePath} (call ${jcodePath} 2>nul || exit /b 0)'`
    )
    expect(parseWindowsGuardedCmdHookCommandDetails(argvCmd!)).toEqual({
      scriptPath: jcodePath,
      args: [],
      quoting: 'argv',
      hasPaneGuard: true,
      hasFallback: false
    })
    expect(createManagedCommandMatcher('jcode-hook.cmd')(argvCmd!)).toBe(true)

    // Legacy #56312 quoted and #65488 pre-pane caret forms stay owned but are always repaired.
    const legacyQuoted = `C:\\Windows\\System32\\cmd.exe /d /v:off /c "if exist ${stopPath} (call ${stopPath} 2>nul || exit /b 0) else (echo {})"`
    const legacyCaret = `C:\\Windows\\System32\\cmd.exe /d /v:off /c if exist ${stopPath} (call ${stopPath} 2^>nul ^|^| exit /b 0) else (echo {})`
    expect(withFallback).not.toContain('"')
    for (const legacy of [legacyQuoted, legacyCaret]) {
      expect(parseWindowsGuardedCmdHookCommand(legacy)).toBe(stopPath)
      expect(createManagedCommandMatcher('antigravity-stop.cmd')(legacy)).toBe(true)
      expect(shouldRepairOrphanedWindowsHookCommand(legacy)).toBe(true)
    }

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

  it('quotes spaced SystemRoot PowerShell launchers and still recognizes legacy unquoted spaced SystemRoot launchers', () => {
    const previousRoot = process.env.SystemRoot
    process.env.SystemRoot = 'D:\\Custom Windows'
    try {
      const wrapped = wrapWindowsGuardedBatchHookCommand(
        'C:\\Users\\Jane Doe\\.orca\\agent-hooks\\antigravity-stop.cmd',
        { fallbackStdout: '{"decision":""}', stdinMayStayOpen: true }
      )
      expect(wrapped).toMatch(
        /^"D:\/Custom Windows\/System32\/WindowsPowerShell\/v1\.0\/powershell\.exe" -NoProfile -EncodedCommand /
      )
      const matchesStop = createManagedCommandMatcher('antigravity-stop.cmd')
      expect(matchesStop(wrapped)).toBe(true)
      // Legacy unquoted spaced SystemRoot form must still match so reinstall/remove cleans it up.
      const legacyUnquoted = wrapped.replace(/^"([^"]+)"/, '$1')
      expect(matchesStop(legacyUnquoted)).toBe(true)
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
    const tampered: [(command: string) => boolean, string][] = [
      [
        matchesPreTool,
        `C:\\Windows\\System32\\cmd.exe /d /v:off /c "if exist ${path} (call C:\\Users\\Alice\\custom.cmd 2>nul || exit /b 0)"`
      ],
      [
        matchesPreTool,
        `C:\\Windows\\System32\\cmd.exe /d /v:off /c "if exist ${path} (call ${path} 2>nul || exit /b 0) else (echo custom)"`
      ],
      [
        matchesPreTool,
        `C:\\Windows\\System32\\cmd.exe /d /v:off /c "if exist C:\\Users\\a&b\\.orca\\agent-hooks\\antigravity-pre-tool-use.cmd (call C:\\Users\\a&b\\.orca\\agent-hooks\\antigravity-pre-tool-use.cmd 2>nul || exit /b 0)"`
      ],
      // User-owned relative, non-.orca, or non-System32 launchers must never be matched or deleted.
      [
        matchesStop,
        'C:\\Windows\\System32\\cmd.exe /d /v:off /c "if exist team\\agent-hooks\\antigravity-stop.cmd (call team\\agent-hooks\\antigravity-stop.cmd 2>nul || exit /b 0) else (echo {})"'
      ],
      [
        matchesStop,
        'C:\\Windows\\System32\\cmd.exe /d /v:off /c "if exist C:\\Users\\Alice\\team\\agent-hooks\\antigravity-stop.cmd (call C:\\Users\\Alice\\team\\agent-hooks\\antigravity-stop.cmd 2>nul || exit /b 0) else (echo {})"'
      ],
      [matchesPreTool, `cmd.exe /d /v:off /c "if exist ${path} (call ${path} 2>nul || exit /b 0)"`],
      [
        matchesPreTool,
        `C:\\Tools\\cmd.exe /d /v:off /c "if exist ${path} (call ${path} 2>nul || exit /b 0)"`
      ]
    ]
    // Each tampered case must be rejected in legacy quoted, legacy caret, and pane-guarded forms.
    const toCaretForm = (legacy: string) =>
      legacy.replace(' /c "', ' /c ').replace(/"$/, '').replace('2>nul || ', '2^>nul ^|^| ')
    const toPaneCaretForm = (legacy: string) => {
      const hasFallback = legacy.includes('else (echo {})')
      const pane = hasFallback
        ? '(if not defined ORCA_PANE_KEY if not defined ORCA_AGENT_PANE (echo {}^& exit 0)) ^& '
        : '(if not defined ORCA_PANE_KEY if not defined ORCA_AGENT_PANE exit 0) ^& '
      return toCaretForm(legacy).replace(' /c if exist ', ` /c ${pane}if exist `)
    }
    expect(
      toPaneCaretForm(
        `C:\\Windows\\System32\\cmd.exe /d /v:off /c "if exist ${path} (call ${path} 2>nul || exit /b 0)"`
      )
    ).toBe(valid)
    for (const [matches, legacy] of tampered) {
      expect(matches(legacy), legacy).toBe(false)
      expect(matches(toCaretForm(legacy)), toCaretForm(legacy)).toBe(false)
      expect(matches(toPaneCaretForm(legacy)), toPaneCaretForm(legacy)).toBe(false)
    }
    // Mismatched fallback between the no-pane exit and missing-file else clause must be rejected.
    expect(
      matchesStop(
        `C:\\Windows\\System32\\cmd.exe /d /v:off /c "(if not defined ORCA_PANE_KEY if not defined ORCA_AGENT_PANE (echo {}& exit 0)) & if exist ${path} (call ${path} 2>nul || exit /b 0)"`
      )
    ).toBe(false)
    expect(
      matchesStop(
        `C:\\Windows\\System32\\cmd.exe /d /v:off /c "(if not defined ORCA_PANE_KEY if not defined ORCA_AGENT_PANE exit 0) & if exist ${path} (call ${path} 2>nul || exit /b 0) else (echo {})"`
      )
    ).toBe(false)
  })

  it.skipIf(process.platform !== 'win32')(
    'exits 0 outside Orca and when missing, and runs the target once with ORCA_PANE_KEY or ORCA_AGENT_PANE under real Windows shells',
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
        const quotedStopCmd = wrapWindowsGuardedBatchHookCommand(stopPath, {
          quoting: 'quoted',
          fallbackStdout: '{}'
        })

        const baseEnv = Object.fromEntries(
          Object.entries(process.env).filter(
            ([k]) => k.toUpperCase() !== 'ORCA_PANE_KEY' && k.toUpperCase() !== 'ORCA_AGENT_PANE'
          )
        )
        const cmdExe = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'cmd.exe')
        const psExe = join(
          process.env.SystemRoot ?? 'C:\\Windows',
          'System32',
          'WindowsPowerShell',
          'v1.0',
          'powershell.exe'
        )
        const unquotedLaunchers = [
          // agy hooks: SysProcAttr.CmdLine = `cmd /s /c "<command>"`.
          (command: string, env: NodeJS.ProcessEnv) =>
            runProcessSync({
              program: cmdExe,
              args: ['/s', '/c', `"${command}"`],
              env,
              windowsVerbatimArguments: true,
              timeoutMs: 5000
            }),
          // agy statusline and pre-1.5.8 hooks: Go exec.Command("cmd", "/c", command) escaping.
          (command: string, env: NodeJS.ProcessEnv) =>
            runProcessSync({ program: cmdExe, args: ['/c', command], env, timeoutMs: 5000 }),
          // agy run_command tool / Node shell:true: `cmd /d /s /c "<command>"`.
          (command: string, env: NodeJS.ProcessEnv) =>
            runProcessSync({
              program: cmdExe,
              args: ['/d', '/s', '/c', `"${command}"`],
              env,
              windowsVerbatimArguments: true,
              timeoutMs: 5000
            })
        ]

        const paneEnvs = [
          { ...baseEnv, ORCA_PANE_KEY: 'tab-1:leaf-1' },
          { ...baseEnv, ORCA_AGENT_PANE: 'tab-1:leaf-1' }
        ]

        for (const runViaCmd of unquotedLaunchers) {
          // Present scripts must NOT execute outside Orca (no pane env).
          mkdirSync(hooksDir, { recursive: true })
          writeFileSync(preToolPath, '@echo off\r\necho SHOULD_NOT_RUN\r\nexit /b 9\r\n')
          writeFileSync(stopPath, '@echo off\r\necho {"decision":"RAN"}\r\nexit /b 0\r\n')

          const outsidePreTool = runViaCmd(preToolCmd, baseEnv)
          expect(outsidePreTool).toMatchObject({ code: 0, stdout: '', stderr: '', timedOut: false })
          const outsideStop = runViaCmd(stopCmd, baseEnv)
          expect(outsideStop).toMatchObject({ code: 0, stderr: '', timedOut: false })
          expect(JSON.parse(outsideStop.stdout.trim())).toEqual({ decision: '' })

          for (const paneEnv of paneEnvs) {
            rmSync(hooksDir, { recursive: true, force: true })
            // Missing scripts must fail open with exit 0 and no stderr.
            const missingPreTool = runViaCmd(preToolCmd, paneEnv)
            expect(missingPreTool).toMatchObject({
              code: 0,
              stdout: '',
              stderr: '',
              timedOut: false
            })

            const missingStop = runViaCmd(stopCmd, paneEnv)
            expect(missingStop.code).toBe(0)
            expect(missingStop.stderr).toBe('')
            expect(missingStop.timedOut).toBe(false)
            expect(JSON.parse(missingStop.stdout.trim())).toEqual({ decision: '' })

            // Present scripts execute and return their output.
            mkdirSync(hooksDir, { recursive: true })
            writeFileSync(preToolPath, '@echo off\r\nexit /b 0\r\n')
            writeFileSync(stopPath, '@echo off\r\necho {"decision":""}\r\nexit /b 0\r\n')

            const presentPreTool = runViaCmd(preToolCmd, paneEnv)
            expect(presentPreTool).toMatchObject({
              code: 0,
              stdout: '',
              stderr: '',
              timedOut: false
            })

            const presentStop = runViaCmd(stopCmd, paneEnv)
            expect(presentStop.code).toBe(0)
            expect(presentStop.stderr).toBe('')
            expect(presentStop.stdout.trim()).toBe('{"decision":""}')

            // A failing script fails open only if the carets reach the inner cmd.exe as 2>nul and ||.
            if (!preToolCmd.includes('-EncodedCommand')) {
              writeFileSync(preToolPath, '@echo off\r\necho boom 1>&2\r\nexit /b 1\r\n')
              const failingPreTool = runViaCmd(preToolCmd, paneEnv)
              expect(failingPreTool).toMatchObject({ code: 0, stderr: '', timedOut: false })
            }
          }
        }

        // Quoted form runs under PowerShell 5.1 as well as cmd /d /s /c.
        mkdirSync(hooksDir, { recursive: true })
        writeFileSync(stopPath, '@echo off\r\necho {"ran":true}\r\nexit /b 0\r\n')
        const psOutside = runProcessSync({
          program: psExe,
          args: ['-NoProfile', '-Command', quotedStopCmd],
          env: baseEnv,
          timeoutMs: 10000
        })
        expect(psOutside).toMatchObject({ code: 0, stderr: '', timedOut: false })
        expect(JSON.parse(psOutside.stdout.trim())).toEqual({})
        const psInside = runProcessSync({
          program: psExe,
          args: ['-NoProfile', '-Command', quotedStopCmd],
          env: paneEnvs[1],
          timeoutMs: 10000
        })
        expect(psInside).toMatchObject({ code: 0, stderr: '', timedOut: false })
        expect(JSON.parse(psInside.stdout.trim())).toEqual({ ran: true })
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    }
  )
})
