import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import type * as NodeOs from 'node:os'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildWindowsHookPowerShellCommand } from '../agent-hooks/installation/commands/windows-hook-command'
import { wrapWindowsPowerShellEncodedCommand } from '../agent-hooks/installation/commands/windows-powershell-hook-launcher'
import { buildManagedCommandDefinition } from '../agent-hooks/installation/configuration/hook-config-schema'
import { readHooksJson } from '../agent-hooks/installation/configuration/hooks-json-read'
import { localDiskSftp } from '../agent-hooks/installation/remote/local-disk-sftp.test-fixture'
import { CURSOR_EVENTS } from './hook-events'
import {
  CURSOR_WINDOWS_PROMPT_WRAPPER_FILE_NAME,
  getPosixManagedCommand,
  getPosixShellManagedCommand,
  getWindowsManagedCommand
} from './hook-script'
import { CursorHookService } from './hook-service'

const { homedirMock } = vi.hoisted(() => ({ homedirMock: vi.fn<() => string>() }))

vi.mock('node:os', async (original) => ({
  ...(await original<typeof NodeOs>()),
  homedir: homedirMock
}))

function decodePowerShellEncodedCommand(command: string): string {
  const match = command.match(/-EncodedCommand\s+([A-Za-z0-9+/=]+)$/)
  expect(match).not.toBeNull()
  return Buffer.from(match![1], 'base64').toString('utf16le')
}

function buildLegacyPowerShellHook(scriptPath: string, response: string): string {
  return wrapWindowsPowerShellEncodedCommand(
    `[Console]::InputEncoding = New-Object System.Text.UTF8Encoding; $OutputEncoding = [Console]::InputEncoding; ${buildWindowsHookPowerShellCommand(
      scriptPath,
      { ORCA_CURSOR_HOOK_RESPONSE: response },
      { fallbackStdout: response, includePaneGuard: false }
    )}`
  )
}

describe('Cursor Windows hook command routing', () => {
  it('registers guarded cmd.exe commands without PowerShell for all events including beforeSubmitPrompt on cmd-safe profiles', () => {
    const core = 'C:\\Users\\dev\\.orca\\agent-hooks\\cursor-hook.cmd'
    const wrapper = `C:\\Users\\dev\\.orca\\agent-hooks\\${CURSOR_WINDOWS_PROMPT_WRAPPER_FILE_NAME}`
    const promptCmd = getWindowsManagedCommand(core, 'beforeSubmitPrompt')
    expect(promptCmd).not.toContain('-EncodedCommand')
    expect(promptCmd).toContain('if not defined ORCA_PANE_KEY if not defined ORCA_AGENT_PANE')
    expect(promptCmd).toContain('{"continue":true}')
    expect(promptCmd).toContain(`if exist ${wrapper}`)
    for (const event of CURSOR_EVENTS.filter((candidate) => candidate !== 'beforeSubmitPrompt')) {
      const cmd = getWindowsManagedCommand(core, event)
      expect(cmd).toContain('if not defined ORCA_PANE_KEY if not defined ORCA_AGENT_PANE')
      expect(cmd).toContain(`if exist ${core}`)
      expect(cmd).not.toContain('-EncodedCommand')
    }
  })

  it.each([
    ['spaced', 'C:\\Users\\Jane Doe\\.orca\\agent-hooks\\cursor-hook.cmd', false],
    ['metacharacter', 'C:\\Users\\a&b^c\\.orca\\agent-hooks\\cursor-hook.cmd', false],
    ['unicode', 'C:\\Users\\Жанна\\.orca\\agent-hooks\\cursor-hook.cmd', true],
    ['unc', '\\\\server\\share\\.orca\\agent-hooks\\cursor-hook.cmd', false]
  ] as const)(
    'falls back to UTF-8 PowerShell with gate fallbackStdout for %s profiles',
    (_kind, core, expectProcessPolicy) => {
      const decodedPrompt = decodePowerShellEncodedCommand(
        getWindowsManagedCommand(core, 'beforeSubmitPrompt')
      )
      const decodedStop = decodePowerShellEncodedCommand(getWindowsManagedCommand(core, 'stop'))

      expect(decodedPrompt).toContain(
        '[Console]::InputEncoding = New-Object System.Text.UTF8Encoding; $OutputEncoding = [Console]::InputEncoding;'
      )
      expect(decodedPrompt).toContain(`Write-Output '{"continue":true}';`)
      expect(decodedStop).toContain(`Write-Output '{}';`)
      expect(decodedPrompt.includes("$env:PSExecutionPolicyPreference='Bypass';")).toBe(
        expectProcessPolicy
      )
    }
  )
})

describe('CursorHookService Windows upgrade, refresh, and cleanup', () => {
  let homeDir: string

  beforeEach(() => {
    homeDir = mkdtempSync(join(tmpdir(), 'orca-cursor-win-'))
    homedirMock.mockReturnValue(homeDir)
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
  })

  afterEach(() => {
    vi.restoreAllMocks()
    rmSync(homeDir, { recursive: true, force: true })
  })

  it('migrates legacy PowerShell hooks on refresh, preserves user hooks, and cleans up on remove', async () => {
    const configPath = join(homeDir, '.cursor', 'hooks.json')
    const corePath = join(homeDir, '.orca', 'agent-hooks', 'cursor-hook.cmd')
    const wrapperPath = join(
      homeDir,
      '.orca',
      'agent-hooks',
      CURSOR_WINDOWS_PROMPT_WRAPPER_FILE_NAME
    )
    const legacyPrompt = buildLegacyPowerShellHook(
      'C:\\Users\\dev\\.orca\\agent-hooks\\cursor-hook.cmd',
      '{"continue":true}'
    )
    const legacyTool = buildLegacyPowerShellHook(
      'C:\\Users\\dev\\.orca\\agent-hooks\\cursor-hook.cmd',
      '{}'
    )

    mkdirSync(dirname(configPath), { recursive: true })
    writeFileSync(
      configPath,
      JSON.stringify({
        version: 1,
        hooks: {
          beforeSubmitPrompt: [{ command: 'C:/tools/user-hook.cmd' }, { command: legacyPrompt }],
          preToolUse: [{ command: legacyTool }]
        }
      })
    )

    const service = new CursorHookService()
    const beforeStatus = service.getStatus()
    expect(beforeStatus.state).toBe('partial')
    expect(beforeStatus.managedHooksPresent).toBe(true)

    await service.refreshManagedScripts()

    const upgraded = readHooksJson(configPath)
    expect(Object.keys(upgraded?.hooks ?? {}).sort()).toEqual(['beforeSubmitPrompt', 'preToolUse'])
    expect(upgraded?.hooks?.beforeSubmitPrompt?.[0]?.command).toBe('C:/tools/user-hook.cmd')
    expect(upgraded?.hooks?.beforeSubmitPrompt?.[1]?.command).not.toBe(legacyPrompt)
    expect(upgraded?.hooks?.preToolUse?.[0]?.command).not.toBe(legacyTool)

    const coreText = readFileSync(corePath, 'utf8')
    const wrapperText = readFileSync(wrapperPath, 'utf8')
    expect(coreText).toContain('setlocal DisableDelayedExpansion\r\n')
    expect(wrapperText).toContain('setlocal DisableDelayedExpansion\r\n')
    expect(wrapperText).toContain(
      '\r\n"%ORCA_CURSOR_HOOK_CORE%"\r\n:missing_core\r\necho {"continue":true}\r\n'
    )
    expect(wrapperText).not.toContain('call "%ORCA_CURSOR_HOOK_CORE%"')

    // Deleting the prompt wrapper while the core remains must be repaired on refresh.
    unlinkSync(wrapperPath)
    await service.refreshManagedScripts()
    expect(existsSync(wrapperPath)).toBe(true)

    const afterRemove = service.remove()
    expect(afterRemove.state).toBe('not_installed')
    expect(afterRemove.managedHooksPresent).toBe(false)
    expect(readHooksJson(configPath)?.hooks).toEqual({
      beforeSubmitPrompt: [{ command: 'C:/tools/user-hook.cmd' }]
    })
  })

  it('does not create scripts on refresh for profiles without active Cursor hooks', async () => {
    const configPath = join(homeDir, '.cursor', 'hooks.json')
    mkdirSync(dirname(configPath), { recursive: true })
    writeFileSync(
      configPath,
      JSON.stringify({
        version: 1,
        hooks: {
          retiredEvent: [
            {
              command: buildLegacyPowerShellHook(
                'C:\\Users\\dev\\.orca\\agent-hooks\\cursor-hook.cmd',
                '{}'
              )
            }
          ]
        }
      })
    )

    const service = new CursorHookService()
    await service.refreshManagedScripts()

    expect(readHooksJson(configPath)?.hooks).toEqual({})
    expect(
      existsSync(join(homeDir, '.orca', 'agent-hooks', CURSOR_WINDOWS_PROMPT_WRAPPER_FILE_NAME))
    ).toBe(false)
    expect(existsSync(join(homeDir, '.orca', 'agent-hooks', 'cursor-hook.cmd'))).toBe(false)
  })
})

describe.skipIf(process.platform === 'win32')('CursorHookService remote install', () => {
  let remoteHome: string

  beforeEach(() => {
    remoteHome = mkdtempSync(join(tmpdir(), 'orca-cursor-remote-'))
  })

  afterEach(() => {
    rmSync(remoteHome, { recursive: true, force: true })
  })

  it('wraps remote commands in /bin/sh -c and strips retired events', async () => {
    const configPath = join(remoteHome, '.cursor', 'hooks.json')
    const remoteScriptPath = `${remoteHome}/.orca/agent-hooks/cursor-hook.sh`
    const legacyPrompt = getPosixManagedCommand(remoteScriptPath, 'beforeSubmitPrompt')
    const legacyRetired = getPosixManagedCommand(remoteScriptPath, 'stop')

    mkdirSync(dirname(configPath), { recursive: true })
    writeFileSync(
      configPath,
      JSON.stringify({
        version: 1,
        hooks: {
          beforeSubmitPrompt: [{ command: '/usr/local/bin/user-hook' }, { command: legacyPrompt }],
          sessionStart: [{ command: legacyRetired }],
          retiredWithUser: [{ command: '/usr/local/bin/keep-me' }, { command: legacyRetired }]
        }
      })
    )

    const service = new CursorHookService()
    const status = await service.installRemote(localDiskSftp(), remoteHome)
    expect(status).toMatchObject({
      agent: 'cursor',
      state: 'installed',
      configPath,
      managedHooksPresent: true,
      detail: null
    })

    const updated = readHooksJson(configPath)
    expect(updated?.hooks?.sessionStart).toBeUndefined()
    expect(updated?.hooks?.retiredWithUser).toEqual([{ command: '/usr/local/bin/keep-me' }])
    expect(updated?.hooks?.beforeSubmitPrompt?.map((entry) => entry.command)).toEqual([
      '/usr/local/bin/user-hook',
      getPosixShellManagedCommand(remoteScriptPath, 'beforeSubmitPrompt')
    ])

    for (const eventName of CURSOR_EVENTS.filter((name) => name !== 'beforeSubmitPrompt')) {
      const entries = updated?.hooks?.[eventName]
      expect(entries).toEqual([
        buildManagedCommandDefinition(getPosixShellManagedCommand(remoteScriptPath, eventName))
      ])
      expect(entries?.[0]?.command?.startsWith('/bin/sh -c ')).toBe(true)
    }

    const firstInstall = readFileSync(configPath, 'utf8')
    await service.installRemote(localDiskSftp(), remoteHome)
    expect(readFileSync(configPath, 'utf8')).toBe(firstInstall)
  })
})

describe('CursorHookService unreadable hooks.json', () => {
  let homeDir: string

  beforeEach(() => {
    homeDir = mkdtempSync(join(tmpdir(), 'orca-cursor-parse-'))
    homedirMock.mockReturnValue(homeDir)
  })

  afterEach(() => {
    rmSync(homeDir, { recursive: true, force: true })
  })

  it('classifies only text that is not JSON as a parse failure', () => {
    const configPath = join(homeDir, '.cursor', 'hooks.json')
    mkdirSync(dirname(configPath), { recursive: true })
    writeFileSync(configPath, '[]')
    const wrongShape = new CursorHookService().install()
    expect(wrongShape.state).toBe('error')
    expect(wrongShape.failureKind).toBeUndefined()
    writeFileSync(configPath, '{')
    expect(new CursorHookService().install()).toMatchObject({
      state: 'error',
      failureKind: 'parse'
    })
  })
})
