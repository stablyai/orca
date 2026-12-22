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

const ENV = { SystemRoot: 'C:\\Windows' }

function decodeEncodedPowerShell(command: string): string {
  const match = command.match(/-EncodedCommand\s+([A-Za-z0-9+/=]+)"?$/i)
  expect(match).not.toBeNull()
  return Buffer.from(match![1], 'base64').toString('utf16le')
}

describe('Windows guarded cmd.exe batch hook command', () => {
  it('wraps cmd-safe drive paths with pane and existence guards across unquoted, quoted, and argv forms', () => {
    const preToolPath = 'C:\\Users\\Alice_1\\.orca\\agent-hooks\\antigravity-pre-tool-use.cmd'
    const stopPath = 'D:\\Users\\RUN~1\\.orca\\agent-hooks\\antigravity-stop.cmd'
    const copilotPath = 'C:\\Users\\Alice_1\\.orca\\agent-hooks\\copilot-hook.cmd'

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

    const b = buildWindowsGuardedCmdHookCommand
    const w = wrapWindowsGuardedBatchHookCommand
    const m = createManagedCommandMatcher
    const mp = m('cursor-before-submit-prompt-hook.cmd')
    const qO0 = {
      quoting: 'quoted' as const,
      args: ['SessionStart'],
      fallbackStdout: '{}',
      env: ENV
    }
    const qArg = b(copilotPath, qO0)!
    const qExp = `C:\\Windows\\System32\\cmd.exe /d /v:off /c "(if not defined ORCA_PANE_KEY if not defined ORCA_AGENT_PANE (echo {}& exit 0)) & if exist ${copilotPath} (call ${copilotPath} SessionStart 2>nul || exit /b 0) else (echo {})"`
    expect(qArg).toBe(qExp)
    const det = parseWindowsGuardedCmdHookCommandDetails(qArg)
    expect(det?.scriptPath === copilotPath && det.quoting === 'quoted' && det.hasPaneGuard).toBe(
      true
    )
    expect(det?.args).toEqual(['SessionStart'])
    const ct = '{"continue":true}'
    const base = 'C:\\Users\\Alice_1\\.orca\\agent-hooks\\'
    const cp = `${base}cursor-before-submit-prompt-hook.cmd`
    const qc = b(cp, { quoting: 'quoted', fallbackStdout: ct, env: ENV })!
    const ic = b(cp, { quoting: 'cmd-inline', fallbackStdout: ct, env: ENV })!
    const kP = 'C:\\Users\\B B\\.orca\\agent-hooks\\kiro-hook.cmd'
    const is = w(kP, { quoting: 'cmd-inline', stdinMayStayOpen: true, env: ENV })
    const sn = b(`${base}grok-hook.cmd`, { quoting: 'shell-neutral', env: ENV })!
    const badCt = b(stopPath, { fallbackStdout: ct, env: ENV })
    const badSn = b(stopPath, { quoting: 'shell-neutral', fallbackStdout: ct, env: ENV })
    const icPre = `(if not defined ORCA_PANE_KEY if not defined ORCA_AGENT_PANE (echo ${ct}& exit 0)) &`
    const snPre = 'C:/Windows/System32/cmd.exe /d/v:off/c "(if not defined '
    const fbOpt = { fallbackStdout: '{"decision":""}', allowJsonObjectFallback: true, env: ENV }
    expect(m('copilot-hook.cmd')(qArg) && parseWindowsGuardedCmdHookCommand(qc) === cp).toBe(true)
    expect(badCt ?? badSn).toBeNull()
    expect(mp(qc.replaceAll('true', 'false')) || mp(qc.replaceAll(ct, '{}'))).toBe(false)
    expect(mp(ic) && ic.startsWith(icPre)).toBe(true)
    expect(is.startsWith('(if not defined ') && m('kiro-hook.cmd')(is)).toBe(true)
    expect(b(stopPath, fbOpt) === withFallback && !withFallback!.includes('"')).toBe(true)
    expect(sn.startsWith(snPre) && m('grok-hook.cmd')(sn)).toBe(true)
    const jOpt = { quoting: 'argv' as const, env: ENV }
    for (const u of ['Alice_1', 'B B', '李']) {
      const c = w(`C:\\Users\\${u}\\.orca\\agent-hooks\\jcode-hook.cmd`, jOpt)
      expect(!c.includes('-EncodedCommand') && m('jcode-hook.cmd')(c)).toBe(true)
    }
    const leg1 = `C:\\Windows\\System32\\cmd.exe /d /v:off /c "if exist ${stopPath} (call ${stopPath} 2>nul || exit /b 0) else (echo {})"`
    const leg2 = `C:\\Windows\\System32\\cmd.exe /d /v:off /c if exist ${stopPath} (call ${stopPath} 2^>nul ^|^| exit /b 0) else (echo {})`
    for (const leg of [leg1, leg2]) {
      const ok =
        parseWindowsGuardedCmdHookCommand(leg) === stopPath && m('antigravity-stop.cmd')(leg)
      expect(ok && shouldRepairOrphanedWindowsHookCommand(leg)).toBe(true)
    }
    expect(b(preToolPath, { env: { SystemRoot: 'D:\\Custom Windows' } })).toBeNull()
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

    // Unsafe paths gate encoded PowerShell behind cmd.exe pane checks across shell-neutral, quoted, and argv forms.
    const w = wrapWindowsGuardedBatchHookCommand
    const m = createManagedCommandMatcher
    const mc = m('claude-hook.cmd')
    const mCop = m('copilot-hook.cmd')
    const sp = 'C:\\Users\\Alice Smith\\.orca\\agent-hooks\\'
    const pc = 'C:\\Users\\B %B\\.orca\\agent-hooks\\'
    const snP = 'C:/Windows/System32/cmd.exe /d/v:off/c "(if not defined ORCA_PANE_KEY '
    const snO = { quoting: 'shell-neutral' as const, fallbackStdout: '{}', env: ENV }
    const psTok = '& C:/Windows/System32/WindowsPowerShell/'
    const snList = [
      w(`${sp}claude-hook.cmd`, snO),
      w(`${pc}orca-agent-hook.exe`, { ...snO, args: ['claude'] })
    ]
    for (const c of snList) {
      expect(c.startsWith(snP) && c.includes(psTok) && mc(c)).toBe(true)
      expect(mc(c.replace('C:/Windows', 'D:/Windows'))).toBe(false)
      expect(mc(c.replace('(echo {}& exit 0)', 'exit 0'))).toBe(false)
    }
    const ev = { ORCA_COPILOT_HOOK_EVENT: 'Stop' }
    const qO = { ...snO, quoting: 'quoted' as const, args: ['Stop'], hookEnv: ev }
    const cop = w(`${sp}copilot-hook.cmd`, qO)
    const copMis = w(`${sp}copilot-hook.cmd`, { ...qO, args: ['SessionStart'] })
    const copLeg = wrapWindowsHookCommand(`${sp}copilot-hook.cmd`, ev)
    const jc = w(`${pc}jcode-hook.cmd`, { quoting: 'argv', env: ENV })
    const qPre = 'C:\\Windows\\System32\\cmd.exe /d /v:off /c "(if not defined '
    const aPre = "'C:\\Windows\\System32\\cmd.exe' /d /v:off /c (if not defined "
    expect(cop.startsWith(qPre) && mCop(cop) && mCop(copLeg) && !mCop(copMis)).toBe(true)
    expect(jc.startsWith(aPre) && m('jcode-hook.cmd')(jc)).toBe(true)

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
          allowJsonObjectFallback: true,
          stdinMayStayOpen: true
        })

        const baseEnv: NodeJS.ProcessEnv = Object.fromEntries(
          Object.entries(process.env).filter(
            ([k]) => k.toUpperCase() !== 'ORCA_PANE_KEY' && k.toUpperCase() !== 'ORCA_AGENT_PANE'
          )
        )
        const paneEnv: NodeJS.ProcessEnv = { ...baseEnv, ORCA_PANE_KEY: 'tab-1:leaf-1' }
        const cmdExe = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'cmd.exe')
        const launchers = [
          // agy hooks: SysProcAttr.CmdLine = `cmd /s /c "<command>"`.
          (command: string, env: NodeJS.ProcessEnv = paneEnv) =>
            runProcessSync({
              program: cmdExe,
              args: ['/s', '/c', `"${command}"`],
              env,
              windowsVerbatimArguments: true,
              timeoutMs: 5000
            }),
          // agy statusline and pre-1.5.8 hooks: Go exec.Command("cmd", "/c", command) escaping.
          (command: string, env: NodeJS.ProcessEnv = paneEnv) =>
            runProcessSync({ program: cmdExe, args: ['/c', command], env, timeoutMs: 5000 }),
          // agy run_command tool (cortex escapeOuterCmd), not hooks: `cmd /d /s /c "<command>"`.
          (command: string, env: NodeJS.ProcessEnv = paneEnv) =>
            runProcessSync({
              program: cmdExe,
              args: ['/d', '/s', '/c', `"${command}"`],
              env,
              windowsVerbatimArguments: true,
              timeoutMs: 5000
            })
        ]

        for (const runViaCmd of launchers) {
          rmSync(hooksDir, { recursive: true, force: true })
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

          // Outside Orca (neither pane variable), present scripts must never execute.
          expect(runViaCmd(preToolCmd, baseEnv)).toMatchObject({ code: 0, stdout: '', stderr: '' })
          expect(JSON.parse(runViaCmd(stopCmd, baseEnv).stdout.trim())).toEqual(
            preToolCmd.includes('-EncodedCommand') ? { decision: '' } : {}
          )

          const presentPreTool = runViaCmd(preToolCmd)
          expect(presentPreTool).toMatchObject({ code: 0, stdout: '', stderr: '', timedOut: false })

          const presentStop = runViaCmd(stopCmd)
          expect(presentStop.code).toBe(0)
          expect(presentStop.stderr).toBe('')
          expect(presentStop.stdout.trim()).toBe('{"decision":""}')
          expect(runViaCmd(stopCmd, { ...baseEnv, ORCA_AGENT_PANE: '1' }).stdout.trim()).toBe(
            '{"decision":""}'
          )

          // A failing script fails open only if the carets reach the inner cmd.exe as 2>nul and ||.
          if (!preToolCmd.includes('-EncodedCommand')) {
            writeFileSync(preToolPath, '@echo off\r\necho boom 1>&2\r\nexit /b 1\r\n')
            const failingPreTool = runViaCmd(preToolCmd)
            expect(failingPreTool).toMatchObject({ code: 0, stderr: '', timedOut: false })
          }
        }
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    }
  )
})
