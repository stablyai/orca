import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as Os from 'node:os'

const home = vi.hoisted(() => ({ dir: '' }))
vi.mock('node:os', async (original) => {
  const os = await original<typeof Os>()
  return { ...os, homedir: () => home.dir }
})
vi.mock('../agent-hooks/installation/scripts/windows-native-hook-publish', () => ({
  publishBundledWindowsNativeHookExecutable: vi.fn(async () => {})
}))

import { ANTIGRAVITY_EVENTS } from './hook-events'
import { AntigravityHookService } from './hook-service'

const configPath = (): string => join(home.dir, '.gemini', 'config', 'hooks.json')
const settingsPath = (): string => join(home.dir, '.gemini', 'antigravity-cli', 'settings.json')
const markerPath = (): string =>
  join(home.dir, '.orca', 'agent-hooks', 'antigravity-tui-state.installed')

function seed(raw: string): void {
  mkdirSync(dirname(configPath()), { recursive: true })
  writeFileSync(configPath(), raw)
}

beforeEach(() => {
  home.dir = mkdtempSync(join(tmpdir(), 'antigravity-win-orphan-'))
})

afterEach(() => {
  rmSync(home.dir, { recursive: true, force: true })
})

describe('Antigravity Windows startup refresh and upgrade', () => {
  it('repairs frozen .319 quoted and #73558 caret/encoded hooks and TUI slots across missing tree, mixed duplicates, TUI alone, install, restart, and remove', async () => {
    const platform = process.platform
    const prevRoot = process.env.SystemRoot
    Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
    process.env.SystemRoot = 'C:\\Windows'
    try {
      const service = new AntigravityHookService()
      service.setWindowsRuntimePathProvider(async () => 'C:\\Orca\\Orca.exe')
      const quotedPreTool =
        'C:\\Windows\\System32\\cmd.exe /d /v:off /c "if exist C:\\Users\\alice\\.orca\\agent-hooks\\antigravity-pre-tool-use.cmd (call C:\\Users\\alice\\.orca\\agent-hooks\\antigravity-pre-tool-use.cmd 2>nul || exit /b 0)"'
      const hourlyCaretPreTool =
        'C:\\Windows\\System32\\cmd.exe /d /v:off /c (if not defined ORCA_PANE_KEY if not defined ORCA_AGENT_PANE exit 0) ^& if exist C:\\Users\\alice\\.orca\\agent-hooks\\antigravity-pre-tool-use.cmd (call C:\\Users\\alice\\.orca\\agent-hooks\\antigravity-pre-tool-use.cmd 2^>nul ^|^| exit /b 0)'
      const hourlyEncPreTool =
        'C:\\Windows\\System32\\cmd.exe /d /v:off /c (if not defined ORCA_PANE_KEY if not defined ORCA_AGENT_PANE exit 0) ^& C:/Windows/System32/WindowsPowerShell/v1.0/powershell.exe -NoProfile -EncodedCommand JABQAHIAbwBnAHIAZQBzAHMAUAByAGUAZgBlAHIAZQBuAGMAZQA9ACcAUwBpAGwAZQBuAHQAbAB5AEMAbwBuAHQAaQBuAHUAZQAnADsAIABpAGYAIAAoAC0AbgBvAHQAIAAoACQAZQBuAHYAOgBPAFIAQwBBAF8AUABBAE4ARQBfAEsARQBZACAALQBvAHIAIAAkAGUAbgB2ADoATwBSAEMAQQBfAEEARwBFAE4AVABfAFAAQQBOAEUAKQApACAAewAgAGUAeABpAHQAIAAwACAAfQA7ACAAdAByAHkAIAB7ACAAUwBlAHQALQBFAHgAZQBjAHUAdABpAG8AbgBQAG8AbABpAGMAeQAgAC0AUwBjAG8AcABlACAAUAByAG8AYwBlAHMAcwAgAC0ARQB4AGUAYwB1AHQAaQBvAG4AUABvAGwAaQBjAHkAIABCAHkAcABhAHMAcwAgAC0ARgBvAHIAYwBlACAALQBFAHIAcgBvAHIAQQBjAHQAaQBvAG4AIABTAGkAbABlAG4AdABsAHkAQwBvAG4AdABpAG4AdQBlACAAfQAgAGMAYQB0AGMAaAAgAHsAfQA7ACAAaQBmACAAKABUAGUAcwB0AC0AUABhAHQAaAAgAC0ATABpAHQAZQByAGEAbABQAGEAdABoACAAJwBDADoAXABVAHMAZQByAHMAXABKAGEAbgBlACAARABvAGUAXAAuAG8AcgBjAGEAXABhAGcAZQBuAHQALQBoAG8AbwBrAHMAXABhAG4AdABpAGcAcgBhAHYAaQB0AHkALQBwAHIAZQAtAHQAbwBvAGwALQB1AHMAZQAuAGMAbQBkACcAIAAtAFAAYQB0AGgAVAB5AHAAZQAgAEwAZQBhAGYAKQAgAHsAIAAmACAAJwBDADoAXABVAHMAZQByAHMAXABKAGEAbgBlACAARABvAGUAXAAuAG8AcgBjAGEAXABhAGcAZQBuAHQALQBoAG8AbwBrAHMAXABhAG4AdABpAGcAcgBhAHYAaQB0AHkALQBwAHIAZQAtAHQAbwBvAGwALQB1AHMAZQAuAGMAbQBkACcAOwAgAGUAeABpAHQAIAAkAEwAQQBTAFQARQBYAEkAVABDAE8ARABFACAAfQA7ACAAZQB4AGkAdAAgADAA'
      const quotedStop =
        'C:\\Windows\\System32\\cmd.exe /d /v:off /c "if exist C:\\Users\\alice\\.orca\\agent-hooks\\antigravity-stop.cmd (call C:\\Users\\alice\\.orca\\agent-hooks\\antigravity-stop.cmd 2>nul || exit /b 0) else (echo {})"'
      const hourlyEncStop =
        'C:/Windows/System32/WindowsPowerShell/v1.0/powershell.exe -NoProfile -EncodedCommand JABQAHIAbwBnAHIAZQBzAHMAUAByAGUAZgBlAHIAZQBuAGMAZQA9ACcAUwBpAGwAZQBuAHQAbAB5AEMAbwBuAHQAaQBuAHUAZQAnADsAIABpAGYAIAAoAC0AbgBvAHQAIAAoACQAZQBuAHYAOgBPAFIAQwBBAF8AUABBAE4ARQBfAEsARQBZACAALQBvAHIAIAAkAGUAbgB2ADoATwBSAEMAQQBfAEEARwBFAE4AVABfAFAAQQBOAEUAKQApACAAewAgAFcAcgBpAHQAZQAtAE8AdQB0AHAAdQB0ACAAJwB7ACIAZABlAGMAaQBzAGkAbwBuACIAOgAiACIAfQAnADsAIABlAHgAaQB0ACAAMAAgAH0AOwAgAHQAcgB5ACAAewAgAFMAZQB0AC0ARQB4AGUAYwB1AHQAaQBvAG4AUABvAGwAaQBjAHkAIAAtAFMAYwBvAHAAZQAgAFAAcgBvAGMAZQBzAHMAIAAtAEUAeABlAGMAdQB0AGkAbwBuAFAAbwBsAGkAYwB5ACAAQgB5AHAAYQBzAHMAIAAtAEYAbwByAGMAZQAgAC0ARQByAHIAbwByAEEAYwB0AGkAbwBuACAAUwBpAGwAZQBuAHQAbAB5AEMAbwBuAHQAaQBuAHUAZQAgAH0AIABjAGEAdABjAGgAIAB7AH0AOwAgAGkAZgAgACgAVABlAHMAdAAtAFAAYQB0AGgAIAAtAEwAaQB0AGUAcgBhAGwAUABhAHQAaAAgACcAQwA6AFwAVQBzAGUAcgBzAFwASgBhAG4AZQAgAEQAbwBlAFwALgBvAHIAYwBhAFwAYQBnAGUAbgB0AC0AaABvAG8AawBzAFwAYQBuAHQAaQBnAHIAYQB2AGkAdAB5AC0AcwB0AG8AcAAuAGMAbQBkACcAIAAtAFAAYQB0AGgAVAB5AHAAZQAgAEwAZQBhAGYAKQAgAHsAIAAmACAAJwBDADoAXABVAHMAZQByAHMAXABKAGEAbgBlACAARABvAGUAXAAuAG8AcgBjAGEAXABhAGcAZQBuAHQALQBoAG8AbwBrAHMAXABhAG4AdABpAGcAcgBhAHYAaQB0AHkALQBzAHQAbwBwAC4AYwBtAGQAJwA7ACAAZQB4AGkAdAAgACQATABBAFMAVABFAFgASQBUAEMATwBEAEUAIAB9ADsAIABXAHIAaQB0AGUALQBPAHUAdABwAHUAdAAgACcAewAiAGQAZQBjAGkAcwBpAG8AbgAiADoAIgAiAH0AJwA7ACAAZQB4AGkAdAAgADAA'
      const quotedTui =
        'C:\\Windows\\System32\\cmd.exe /d /v:off /c "if exist C:\\Users\\alice\\.orca\\agent-hooks\\antigravity-tui-state.cmd (call C:\\Users\\alice\\.orca\\agent-hooks\\antigravity-tui-state.cmd 2>nul || exit /b 0)"'
      const hourlyCaretTui =
        'C:\\Windows\\System32\\cmd.exe /d /v:off /c (if not defined ORCA_PANE_KEY if not defined ORCA_AGENT_PANE exit 0) ^& if exist C:\\Users\\alice\\.orca\\agent-hooks\\antigravity-tui-state.cmd (call C:\\Users\\alice\\.orca\\agent-hooks\\antigravity-tui-state.cmd 2^>nul ^|^| exit /b 0)'
      const userEditedPreTool = `${quotedPreTool} & echo user`

      // 1. TUI alone with missing hooks.json and missing ~/.orca/agent-hooks tree.
      mkdirSync(dirname(settingsPath()), { recursive: true })
      writeFileSync(
        settingsPath(),
        `${JSON.stringify({ title: { type: 'command', command: 'echo user-title' }, statusLine: { type: 'command', command: hourlyCaretTui, stack_with_default: true }, theme: 'dark' }, null, 2)}\n`
      )
      await service.refreshManagedScripts()
      expect(existsSync(configPath())).toBe(false)
      expect(existsSync(markerPath())).toBe(false)
      expect(existsSync(join(home.dir, '.orca', 'agent-hooks'))).toBe(false)
      const tuiAloneAfter = JSON.parse(readFileSync(settingsPath(), 'utf8'))
      expect(tuiAloneAfter.title).toEqual({ type: 'command', command: 'echo user-title' })
      expect(tuiAloneAfter.theme).toBe('dark')
      expect(tuiAloneAfter.statusLine.stack_with_default).toBe(true)
      expect(tuiAloneAfter.statusLine.command).not.toBe(hourlyCaretTui)
      expect(tuiAloneAfter.statusLine.command).not.toContain('ORCA_PANE_KEY')

      // 2. Missing tree + mixed duplicates + user edits + stale quoted TUI title.
      seed(
        `${JSON.stringify({
          'orca-status': {
            PreToolUse: [
              {
                matcher: '*',
                hooks: [
                  { type: 'command', command: userEditedPreTool, timeout: 15 },
                  { type: 'command', command: quotedPreTool, timeout: 10 },
                  { type: 'command', command: hourlyCaretPreTool, timeout: 30 },
                  { type: 'command', command: hourlyEncPreTool, timeout: 30 }
                ]
              }
            ],
            Stop: [
              { type: 'command', command: 'echo user-stop', timeout: 15 },
              { type: 'command', command: quotedStop, timeout: 10 },
              { type: 'command', command: hourlyEncStop, timeout: 30 }
            ]
          }
        })}\n`
      )
      writeFileSync(
        settingsPath(),
        `${JSON.stringify({ title: { type: 'command', command: quotedTui }, statusLine: { type: 'command', command: 'echo user-status' } }, null, 2)}\n`
      )
      await service.refreshManagedScripts()
      const hooksAfterRefresh = readFileSync(configPath(), 'utf8')
      const settingsAfterRefresh = readFileSync(settingsPath(), 'utf8')
      expect(JSON.parse(hooksAfterRefresh)['orca-status'].PreToolUse[0].hooks[0].command).toBe(
        userEditedPreTool
      )
      for (const h of JSON.parse(hooksAfterRefresh)['orca-status'].PreToolUse[0].hooks.slice(1)) {
        expect(h.command).not.toContain('"if exist')
        expect(h.command).not.toContain('ORCA_PANE_KEY')
      }
      expect(JSON.parse(settingsAfterRefresh).title.command).not.toBe(quotedTui)
      expect(JSON.parse(settingsAfterRefresh).statusLine).toEqual({
        type: 'command',
        command: 'echo user-status'
      })
      expect(existsSync(markerPath())).toBe(false)

      // Restart after refresh performs no second config write.
      rmSync(`${configPath()}.bak`, { force: true })
      rmSync(`${settingsPath()}.bak`, { force: true })
      await service.refreshManagedScripts()
      expect(readFileSync(configPath(), 'utf8')).toBe(hooksAfterRefresh)
      expect(readFileSync(settingsPath(), 'utf8')).toBe(settingsAfterRefresh)
      expect(existsSync(`${configPath()}.bak`)).toBe(false)
      expect(existsSync(`${settingsPath()}.bak`)).toBe(false)

      // Install deduplicates mixed duplicates to one owned entry per event and one TUI slot.
      expect((await service.install()).state).toBe('installed')
      const installedBundle = JSON.parse(readFileSync(configPath(), 'utf8'))['orca-status']
      for (const ev of ANTIGRAVITY_EVENTS) {
        const owned =
          ev.schema === 'tool'
            ? installedBundle[ev.eventName].filter((d: { hooks: { command: string }[] }) =>
                d.hooks.some((h) => h.command !== userEditedPreTool)
              )
            : installedBundle[ev.eventName].filter(
                (d: { command: string }) => d.command !== 'echo user-stop'
              )
        expect(owned, ev.eventName).toHaveLength(1)
      }
      expect(installedBundle.PreToolUse[0].hooks[0].command).toBe(userEditedPreTool)
      const installedSettings = JSON.parse(readFileSync(settingsPath(), 'utf8'))
      expect(installedSettings.statusLine).toEqual({ type: 'command', command: 'echo user-status' })
      expect(installedSettings.title.command).not.toContain('"if exist')

      // Restart after install performs no second config write; remove keeps custom entries intact.
      const hooksAfterInstall = readFileSync(configPath(), 'utf8')
      const settingsAfterInstall = readFileSync(settingsPath(), 'utf8')
      rmSync(`${configPath()}.bak`, { force: true })
      rmSync(`${settingsPath()}.bak`, { force: true })
      await service.refreshManagedScripts()
      expect(existsSync(`${configPath()}.bak`)).toBe(false)
      expect(existsSync(`${settingsPath()}.bak`)).toBe(false)
      expect(readFileSync(configPath(), 'utf8')).toBe(hooksAfterInstall)
      expect(readFileSync(settingsPath(), 'utf8')).toBe(settingsAfterInstall)

      expect(await service.remove()).toMatchObject({
        state: 'not_installed',
        managedHooksPresent: false
      })
      expect(JSON.parse(readFileSync(configPath(), 'utf8'))['orca-status']).toEqual({
        PreToolUse: [
          { matcher: '*', hooks: [{ type: 'command', command: userEditedPreTool, timeout: 15 }] }
        ],
        Stop: [{ type: 'command', command: 'echo user-stop', timeout: 15 }]
      })
      expect(JSON.parse(readFileSync(settingsPath(), 'utf8'))).toEqual({
        statusLine: { type: 'command', command: 'echo user-status' }
      })
    } finally {
      Object.defineProperty(process, 'platform', { configurable: true, value: platform })
      if (prevRoot === undefined) {
        delete process.env.SystemRoot
      } else {
        process.env.SystemRoot = prevRoot
      }
    }
  })
})
