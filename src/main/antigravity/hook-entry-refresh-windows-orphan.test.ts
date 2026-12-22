import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, win32 } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as Os from 'node:os'
import * as agyGate from '../../shared/shell/launch/agents/agy-shell-function'

// A cmd-safe drive-letter scripts dir that never exists on any host, so repairs take the caret cmd.exe form.
const home = vi.hoisted(() => ({
  dir: '',
  scriptsDir: `C:\\orca-test-orphan-${process.pid}\\.orca\\agent-hooks`
}))
vi.mock('node:os', async (original) => {
  const os = await original<typeof Os>()
  return { ...os, homedir: () => home.dir }
})
vi.mock('../agent-hooks/installation/scripts/managed-hook-script-path', async () => {
  const path = await import('node:path')
  return {
    getSharedManagedScriptPath: (scriptFileName: string) =>
      path.win32.join(home.scriptsDir, scriptFileName)
  }
})

import { wrapWindowsHookCommand } from '../agent-hooks/installation/commands/windows-hook-command'
import { getSystem32ExePath } from '../windows/windows-command-paths'
import { AntigravityHookService } from './hook-service'

const configPath = (): string => join(home.dir, '.gemini', 'config', 'hooks.json')

function seed(raw: string): void {
  mkdirSync(dirname(configPath()), { recursive: true })
  writeFileSync(configPath(), raw)
}

beforeEach(() => {
  vi.spyOn(agyGate, 'agyProfileRoutingEnabled').mockReturnValue(false)
  home.dir = mkdtempSync(join(tmpdir(), 'antigravity-entry-refresh-'))
})

afterEach(() => {
  vi.restoreAllMocks()
  rmSync(home.dir, { recursive: true, force: true })
})

it('repairs orphaned args-split PowerShell and cmd.exe Windows entries when scripts are missing, while leaving guarded, foreign, and custom-arg entries untouched', async () => {
  const platform = process.platform
  const prevSystemRoot = process.env.SystemRoot
  Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
  process.env.SystemRoot = 'C:\\Windows'
  try {
    const service = new AntigravityHookService()
    const legacyReadToEnd = wrapWindowsHookCommand(
      'C:\\Users\\Jane Doe\\.orca\\agent-hooks\\antigravity-pre-tool-use.cmd'
    )
    const [psExe, ...psArgs] = legacyReadToEnd.split(' ')
    const safeGuardScript =
      "if (-not ($env:ORCA_PANE_KEY -or $env:ORCA_AGENT_PANE)) { exit 0 }; if (Test-Path -LiteralPath 'C:/Users/Jane Doe/.orca/agent-hooks/antigravity-pre-tool-use.cmd' -PathType Leaf) { & 'C:/Users/Jane Doe/.orca/agent-hooks/antigravity-pre-tool-use.cmd'; exit $LASTEXITCODE }; exit 0"
    const safePsArgs = [
      '-NoProfile',
      '-EncodedCommand',
      Buffer.from(safeGuardScript, 'utf16le').toString('base64')
    ]
    const customPsArgs = [...psArgs, '--custom']
    const stopScript = win32.join(home.scriptsDir, 'antigravity-stop.cmd')
    const orphanedCmdArgs = ['/c', stopScript]
    // #56312 quoted guard and #65488 pre-pane caret guard must both upgrade to the pane-gated form.
    const legacyQuotedGuard = `C:\\Windows\\System32\\cmd.exe /d /v:off /c "if exist ${stopScript} (call ${stopScript} 2>nul || exit /b 0) else (echo {})"`
    const legacyCaretGuard = `C:\\Windows\\System32\\cmd.exe /d /v:off /c if exist ${stopScript} (call ${stopScript} 2^>nul ^|^| exit /b 0) else (echo {})`
    const foreignCmdArgs = ['/c', 'C:\\team\\agent-hooks\\antigravity-stop.cmd']

    seed(
      `${JSON.stringify({
        'orca-status': {
          PreToolUse: [
            {
              matcher: '*',
              hooks: [
                { type: 'command', command: psExe, args: psArgs, timeout: 10 },
                { type: 'command', command: 'powershell.exe', args: safePsArgs, timeout: 15 },
                { type: 'command', command: psExe, args: customPsArgs, timeout: 15 }
              ]
            }
          ],
          Stop: [
            { type: 'command', command: 'cmd.exe', args: orphanedCmdArgs, timeout: 10 },
            { type: 'command', command: 'cmd.exe', args: foreignCmdArgs, timeout: 15 },
            { type: 'command', command: legacyQuotedGuard, timeout: 30 },
            { type: 'command', command: legacyCaretGuard, timeout: 30 }
          ]
        }
      })}\n`
    )

    await service.refreshManagedScripts()

    const after = JSON.parse(readFileSync(configPath(), 'utf8'))['orca-status']
    expect(after.PreToolUse[0].hooks[0]).not.toHaveProperty('args')
    expect(after.PreToolUse[0].hooks[0].command).toMatch(/if exist |-EncodedCommand /i)
    expect(after.PreToolUse[0].hooks[0].command).not.toBe(legacyReadToEnd)
    expect(after.PreToolUse[0].hooks[0].timeout).toBe(30)
    expect(after.PreToolUse[0].hooks[1]).toEqual({
      type: 'command',
      command: 'powershell.exe',
      args: safePsArgs,
      timeout: 15
    })
    expect(after.PreToolUse[0].hooks[2]).toEqual({
      type: 'command',
      command: psExe,
      args: customPsArgs,
      timeout: 15
    })
    expect(after.Stop[0]).not.toHaveProperty('args')
    expect(after.Stop[0].command).toMatch(/if exist |-EncodedCommand /i)
    expect(after.Stop[0].timeout).toBe(30)
    expect(after.Stop[1]).toEqual({
      type: 'command',
      command: 'cmd.exe',
      args: foreignCmdArgs,
      timeout: 15
    })
    const expectedStop = `${getSystem32ExePath('cmd.exe')} /d /v:off /c (if not defined ORCA_PANE_KEY if not defined ORCA_AGENT_PANE (echo {}^& exit 0)) ^& if exist ${stopScript} (call ${stopScript} 2^>nul ^|^| exit /b 0) else (echo {})`
    expect(after.Stop[2].command).toBe(expectedStop)
    expect(after.Stop[3].command).toBe(expectedStop)
    const repairedRaw = readFileSync(configPath(), 'utf8')
    await service.refreshManagedScripts()
    expect(readFileSync(configPath(), 'utf8')).toBe(repairedRaw)
  } finally {
    if (prevSystemRoot === undefined) {
      delete process.env.SystemRoot
    } else {
      process.env.SystemRoot = prevSystemRoot
    }
    Object.defineProperty(process, 'platform', { configurable: true, value: platform })
  }
})
