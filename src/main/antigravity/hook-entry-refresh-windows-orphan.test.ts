import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as Os from 'node:os'
import type * as ScriptPath from '../agent-hooks/installation/scripts/managed-hook-script-path'
import type * as ScriptRefresh from '../agent-hooks/installation/scripts/managed-hook-script-refresh'
import type * as ScriptWrite from '../agent-hooks/installation/scripts/managed-hook-script-write'

const WIN_HOOKS_PREFIX = 'C:\\Users\\alice\\.orca\\agent-hooks\\'
const home = vi.hoisted(() => ({ dir: '' }))
const toDiskPath = (p: string): string =>
  p.startsWith(WIN_HOOKS_PREFIX)
    ? join(home.dir, '.orca', 'agent-hooks', p.slice(WIN_HOOKS_PREFIX.length))
    : p

vi.mock('node:os', async (original) => {
  const os = await original<typeof Os>()
  return { ...os, homedir: () => home.dir }
})
vi.mock('../agent-hooks/installation/scripts/managed-hook-script-path', async (original) => {
  const mod = await original<typeof ScriptPath>()
  return {
    ...mod,
    getSharedManagedScriptPath: (fileName: string) =>
      fileName.endsWith('.cmd')
        ? `${WIN_HOOKS_PREFIX}${fileName}`
        : mod.getSharedManagedScriptPath(fileName)
  }
})
vi.mock('../agent-hooks/installation/scripts/managed-hook-script-write', async (original) => {
  const mod = await original<typeof ScriptWrite>()
  return {
    ...mod,
    writeManagedScript: (
      scriptPath: string,
      content: string | Buffer,
      options?: Parameters<typeof mod.writeManagedScript>[2]
    ) => mod.writeManagedScript(toDiskPath(scriptPath), content, options)
  }
})
vi.mock('../agent-hooks/installation/scripts/managed-hook-script-refresh', async (original) => {
  const mod = await original<typeof ScriptRefresh>()
  return {
    ...mod,
    refreshManagedScriptIfPresent: (
      scriptPath: string,
      content: string | Buffer,
      options?: Parameters<typeof mod.refreshManagedScriptIfPresent>[2]
    ) => mod.refreshManagedScriptIfPresent(toDiskPath(scriptPath), content, options),
    restoreManagedScript: (
      scriptPath: string,
      content: string | Buffer,
      options?: Parameters<typeof mod.restoreManagedScript>[2]
    ) => mod.restoreManagedScript(toDiskPath(scriptPath), content, options),
    scriptStillExists: (scriptPath: string) => mod.scriptStillExists(toDiskPath(scriptPath))
  }
})
vi.mock('../agent-hooks/installation/scripts/windows-native-hook-publish', () => ({
  publishBundledWindowsNativeHookExecutable: vi.fn(async () => {})
}))

import {
  ANTIGRAVITY_EVENTS,
  ANTIGRAVITY_REPAIRED_EVENTS,
  type AntigravityEvent
} from './hook-events'
import { AntigravityHookService } from './hook-service'

const configPath = (): string => join(home.dir, '.gemini', 'config', 'hooks.json')

const expectedCommand = (event: AntigravityEvent): string => {
  const script = `${WIN_HOOKS_PREFIX}${event.windowsWrapperFileName}`
  const fallback = event.eventName === 'PreToolUse' ? '' : ' else (echo {})'
  return `C:\\Windows\\System32\\cmd.exe /d /v:off /c if exist ${script} (call ${script} 2^>nul ^|^| exit /b 0)${fallback}`
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null

const getBundle = (raw: string): Record<string, unknown> => {
  const parsed: unknown = JSON.parse(raw)
  if (!isRecord(parsed) || !isRecord(parsed['orca-status'])) {
    throw new Error('Expected orca-status bundle object')
  }
  return parsed['orca-status']
}

const listEventCommands = (
  bundle: Record<string, unknown>,
  target: AntigravityEvent | AntigravityEvent['eventName']
): string[] => {
  const event = ANTIGRAVITY_REPAIRED_EVENTS.find(
    ({ eventName }) => eventName === (typeof target === 'string' ? target : target.eventName)
  )!
  const definitions = bundle[event.eventName]
  if (!Array.isArray(definitions)) {
    return []
  }
  if (event.schema === 'tool') {
    return definitions.flatMap((def) =>
      isRecord(def) && Array.isArray(def.hooks)
        ? def.hooks.map((hook) =>
            isRecord(hook) && typeof hook.command === 'string' ? hook.command : ''
          )
        : []
    )
  }
  return definitions.map((def) =>
    isRecord(def) && typeof def.command === 'string' ? def.command : ''
  )
}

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
  it('repairs frozen .319 quoted and #73558 caret/encoded hooks across missing tree, restart, install deduplication, and remove', async () => {
    const platform = process.platform
    const prevRoot = process.env.SystemRoot
    Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
    process.env.SystemRoot = 'C:\\Windows'
    try {
      const service = new AntigravityHookService()
      service.setWindowsRuntimePathProvider(async () => 'C:\\Orca\\Orca.exe')
      const quotedPreInvocation =
        'C:\\Windows\\System32\\cmd.exe /d /v:off /c "if exist C:\\Users\\alice\\.orca\\agent-hooks\\antigravity-pre-invocation.cmd (call C:\\Users\\alice\\.orca\\agent-hooks\\antigravity-pre-invocation.cmd 2>nul || exit /b 0) else (echo {})"'
      const hourlyCaretPostInvocation =
        'C:\\Windows\\System32\\cmd.exe /d /v:off /c (if not defined ORCA_PANE_KEY if not defined ORCA_AGENT_PANE (echo {}^& exit 0)) ^& if exist C:\\Users\\alice\\.orca\\agent-hooks\\antigravity-post-invocation.cmd (call C:\\Users\\alice\\.orca\\agent-hooks\\antigravity-post-invocation.cmd 2^>nul ^|^| exit /b 0) else (echo {})'
      const quotedPreTool =
        'C:\\Windows\\System32\\cmd.exe /d /v:off /c "if exist C:\\Users\\alice\\.orca\\agent-hooks\\antigravity-pre-tool-use.cmd (call C:\\Users\\alice\\.orca\\agent-hooks\\antigravity-pre-tool-use.cmd 2>nul || exit /b 0)"'
      const hourlyCaretPreTool =
        'C:\\Windows\\System32\\cmd.exe /d /v:off /c (if not defined ORCA_PANE_KEY if not defined ORCA_AGENT_PANE exit 0) ^& if exist C:\\Users\\alice\\.orca\\agent-hooks\\antigravity-pre-tool-use.cmd (call C:\\Users\\alice\\.orca\\agent-hooks\\antigravity-pre-tool-use.cmd 2^>nul ^|^| exit /b 0)'
      const hourlyEncPreTool =
        'C:\\Windows\\System32\\cmd.exe /d /v:off /c (if not defined ORCA_PANE_KEY if not defined ORCA_AGENT_PANE exit 0) ^& C:/Windows/System32/WindowsPowerShell/v1.0/powershell.exe -NoProfile -EncodedCommand JABQAHIAbwBnAHIAZQBzAHMAUAByAGUAZgBlAHIAZQBuAGMAZQA9ACcAUwBpAGwAZQBuAHQAbAB5AEMAbwBuAHQAaQBuAHUAZQAnADsAIABpAGYAIAAoAC0AbgBvAHQAIAAoACQAZQBuAHYAOgBPAFIAQwBBAF8AUABBAE4ARQBfAEsARQBZACAALQBvAHIAIAAkAGUAbgB2ADoATwBSAEMAQQBfAEEARwBFAE4AVABfAFAAQQBOAEUAKQApACAAewAgAGUAeABpAHQAIAAwACAAfQA7ACAAdAByAHkAIAB7ACAAUwBlAHQALQBFAHgAZQBjAHUAdABpAG8AbgBQAG8AbABpAGMAeQAgAC0AUwBjAG8AcABlACAAUAByAG8AYwBlAHMAcwAgAC0ARQB4AGUAYwB1AHQAaQBvAG4AUABvAGwAaQBjAHkAIABCAHkAcABhAHMAcwAgAC0ARgBvAHIAYwBlACAALQBFAHIAcgBvAHIAQQBjAHQAaQBvAG4AIABTAGkAbABlAG4AdABsAHkAQwBvAG4AdABpAG4AdQBlACAAfQAgAGMAYQB0AGMAaAAgAHsAfQA7ACAAaQBmACAAKABUAGUAcwB0AC0AUABhAHQAaAAgAC0ATABpAHQAZQByAGEAbABQAGEAdABoACAAJwBDADoAXABVAHMAZQByAHMAXABKAGEAbgBlACAARABvAGUAXAAuAG8AcgBjAGEAXABhAGcAZQBuAHQALQBoAG8AbwBrAHMAXABhAG4AdABpAGcAcgBhAHYAaQB0AHkALQBwAHIAZQAtAHQAbwBvAGwALQB1AHMAZQAuAGMAbQBkACcAIAAtAFAAYQB0AGgAVAB5AHAAZQAgAEwAZQBhAGYAKQAgAHsAIAAmACAAJwBDADoAXABVAHMAZQByAHMAXABKAGEAbgBlACAARABvAGUAXAAuAG8AcgBjAGEAXABhAGcAZQBuAHQALQBoAG8AbwBrAHMAXABhAG4AdABpAGcAcgBhAHYAaQB0AHkALQBwAHIAZQAtAHQAbwBvAGwALQB1AHMAZQAuAGMAbQBkACcAOwAgAGUAeABpAHQAIAAkAEwAQQBTAFQARQBYAEkAVABDAE8ARABFACAAfQA7ACAAZQB4AGkAdAAgADAA'
      const quotedPostTool =
        'C:\\Windows\\System32\\cmd.exe /d /v:off /c "if exist C:\\Users\\alice\\.orca\\agent-hooks\\antigravity-post-tool-use.cmd (call C:\\Users\\alice\\.orca\\agent-hooks\\antigravity-post-tool-use.cmd 2>nul || exit /b 0) else (echo {})"'
      const quotedStop =
        'C:\\Windows\\System32\\cmd.exe /d /v:off /c "if exist C:\\Users\\alice\\.orca\\agent-hooks\\antigravity-stop.cmd (call C:\\Users\\alice\\.orca\\agent-hooks\\antigravity-stop.cmd 2>nul || exit /b 0) else (echo {})"'
      const hourlyEncStop =
        'C:/Windows/System32/WindowsPowerShell/v1.0/powershell.exe -NoProfile -EncodedCommand JABQAHIAbwBnAHIAZQBzAHMAUAByAGUAZgBlAHIAZQBuAGMAZQA9ACcAUwBpAGwAZQBuAHQAbAB5AEMAbwBuAHQAaQBuAHUAZQAnADsAIABpAGYAIAAoAC0AbgBvAHQAIAAoACQAZQBuAHYAOgBPAFIAQwBBAF8AUABBAE4ARQBfAEsARQBZACAALQBvAHIAIAAkAGUAbgB2ADoATwBSAEMAQQBfAEEARwBFAE4AVABfAFAAQQBOAEUAKQApACAAewAgAFcAcgBpAHQAZQAtAE8AdQB0AHAAdQB0ACAAJwB7ACIAZABlAGMAaQBzAGkAbwBuACIAOgAiACIAfQAnADsAIABlAHgAaQB0ACAAMAAgAH0AOwAgAHQAcgB5ACAAewAgAFMAZQB0AC0ARQB4AGUAYwB1AHQAaQBvAG4AUABvAGwAaQBjAHkAIAAtAFMAYwBvAHAAZQAgAFAAcgBvAGMAZQBzAHMAIAAtAEUAeABlAGMAdQB0AGkAbwBuAFAAbwBsAGkAYwB5ACAAQgB5AHAAYQBzAHMAIAAtAEYAbwByAGMAZQAgAC0ARQByAHIAbwByAEEAYwB0AGkAbwBuACAAUwBpAGwAZQBuAHQAbAB5AEMAbwBuAHQAaQBuAHUAZQAgAH0AIABjAGEAdABjAGgAIAB7AH0AOwAgAGkAZgAgACgAVABlAHMAdAAtAFAAYQB0AGgAIAAtAEwAaQB0AGUAcgBhAGwAUABhAHQAaAAgACcAQwA6AFwAVQBzAGUAcgBzAFwASgBhAG4AZQAgAEQAbwBlAFwALgBvAHIAYwBhAFwAYQBnAGUAbgB0AC0AaABvAG8AawBzAFwAYQBuAHQAaQBnAHIAYQB2AGkAdAB5AC0AcwB0AG8AcAAuAGMAbQBkACcAIAAtAFAAYQB0AGgAVAB5AHAAZQAgAEwAZQBhAGYAKQAgAHsAIAAmACAAJwBDADoAXABVAHMAZQByAHMAXABKAGEAbgBlACAARABvAGUAXAAuAG8AcgBjAGEAXABhAGcAZQBuAHQALQBoAG8AbwBrAHMAXABhAG4AdABpAGcAcgBhAHYAaQB0AHkALQBzAHQAbwBwAC4AYwBtAGQAJwA7ACAAZQB4AGkAdAAgACQATABBAFMAVABFAFgASQBUAEMATwBEAEUAIAB9ADsAIABXAHIAaQB0AGUALQBPAHUAdABwAHUAdAAgACcAewAiAGQAZQBjAGkAcwBpAG8AbgAiADoAIgAiAH0AJwA7ACAAZQB4AGkAdAAgADAA'
      const userEditedPreTool = `${quotedPreTool} & echo user`

      // Missing ~/.orca/agent-hooks tree + mixed stale entries across all events + user entries.
      seed(
        `${JSON.stringify({
          'orca-status': {
            PreInvocation: [{ type: 'command', command: quotedPreInvocation, timeout: 10 }],
            PostInvocation: [{ type: 'command', command: hourlyCaretPostInvocation, timeout: 30 }],
            Stop: [
              { type: 'command', command: 'echo user-stop', timeout: 15 },
              { type: 'command', command: quotedStop, timeout: 10 },
              { type: 'command', command: hourlyEncStop, timeout: 30 }
            ],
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
            PostToolUse: [
              { matcher: '*', hooks: [{ type: 'command', command: quotedPostTool, timeout: 10 }] }
            ]
          }
        })}\n`
      )

      await service.refreshManagedScripts()
      expect(existsSync(join(home.dir, '.orca', 'agent-hooks'))).toBe(false)
      const hooksAfterRefresh = readFileSync(configPath(), 'utf8')
      const refreshedBundle = getBundle(hooksAfterRefresh)
      const expectedByEvent = Object.fromEntries(
        ANTIGRAVITY_REPAIRED_EVENTS.map((ev) => [ev.eventName, expectedCommand(ev)])
      )
      expect(listEventCommands(refreshedBundle, 'PreInvocation')).toEqual([
        expectedByEvent.PreInvocation
      ])
      expect(listEventCommands(refreshedBundle, 'PostInvocation')).toEqual([
        expectedByEvent.PostInvocation
      ])
      expect(listEventCommands(refreshedBundle, 'Stop')).toEqual([
        'echo user-stop',
        expectedByEvent.Stop,
        expectedByEvent.Stop
      ])
      expect(listEventCommands(refreshedBundle, 'PreToolUse')).toEqual([
        userEditedPreTool,
        expectedByEvent.PreToolUse,
        expectedByEvent.PreToolUse,
        expectedByEvent.PreToolUse
      ])
      expect(listEventCommands(refreshedBundle, 'PostToolUse')).toEqual([
        expectedByEvent.PostToolUse
      ])

      // Restart performs no second config write.
      rmSync(`${configPath()}.bak`, { force: true })
      await service.refreshManagedScripts()
      expect(existsSync(`${configPath()}.bak`)).toBe(false)
      expect(readFileSync(configPath(), 'utf8')).toBe(hooksAfterRefresh)

      // Install drops the retired PostInvocation hook and deduplicates mixed duplicates to one owned command per event (counting commands, not definitions).
      expect((await service.install()).state).toBe('installed')
      const installedBundle = getBundle(readFileSync(configPath(), 'utf8'))
      expect(installedBundle).not.toHaveProperty('PostInvocation')
      for (const ev of ANTIGRAVITY_EVENTS) {
        const commands = listEventCommands(installedBundle, ev)
        const owned = commands.filter((c) => c !== userEditedPreTool && c !== 'echo user-stop')
        expect(owned, ev.eventName).toEqual([expectedByEvent[ev.eventName]])
      }
      expect(listEventCommands(installedBundle, 'Stop')).toEqual([
        'echo user-stop',
        expectedByEvent.Stop
      ])
      expect(listEventCommands(installedBundle, 'PreToolUse')).toEqual([
        userEditedPreTool,
        expectedByEvent.PreToolUse
      ])

      // Remove keeps custom entries intact.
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
