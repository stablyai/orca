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
import { readHooksJson } from '../agent-hooks/installation/configuration/hooks-json-read'
import { CURSOR_EVENTS } from './hook-events'
import { CURSOR_WINDOWS_PROMPT_WRAPPER_FILE_NAME, getWindowsManagedCommand } from './hook-script'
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
      { fallbackStdout: response }
    )}`
  )
}

describe('Cursor Windows hook command routing', () => {
  it('registers direct forward-slash .cmd paths for cmd-safe profiles without PowerShell', () => {
    const core = 'C:\\Users\\dev\\.orca\\agent-hooks\\cursor-hook.cmd'
    expect(getWindowsManagedCommand(core, 'beforeSubmitPrompt')).toBe(
      `C:/Users/dev/.orca/agent-hooks/${CURSOR_WINDOWS_PROMPT_WRAPPER_FILE_NAME}`
    )
    for (const event of CURSOR_EVENTS.filter((candidate) => candidate !== 'beforeSubmitPrompt')) {
      expect(getWindowsManagedCommand(core, event)).toBe(
        'C:/Users/dev/.orca/agent-hooks/cursor-hook.cmd'
      )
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

describe('CursorHookService CURSOR_CONFIG_DIR override', () => {
  let homeDir: string

  beforeEach(() => {
    homeDir = mkdtempSync(join(tmpdir(), 'orca-cursor-dir-'))
    homedirMock.mockReturnValue(homeDir)
    vi.stubEnv('CURSOR_CONFIG_DIR', '')
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    rmSync(homeDir, { recursive: true, force: true })
  })

  it('installs and removes managed hooks under an absolute CURSOR_CONFIG_DIR', () => {
    const overrideDir = join(homeDir, 'custom-cursor-config')
    const overrideConfigPath = join(overrideDir, 'hooks.json')
    const defaultConfigPath = join(homeDir, '.cursor', 'hooks.json')
    mkdirSync(overrideDir, { recursive: true })
    writeFileSync(
      overrideConfigPath,
      JSON.stringify({ version: 1, hooks: { stop: [{ command: 'user-stop' }] } })
    )
    vi.stubEnv('CURSOR_CONFIG_DIR', overrideDir)

    const service = new CursorHookService()
    expect(service.install()).toMatchObject({
      state: 'installed',
      configPath: overrideConfigPath
    })
    expect(existsSync(defaultConfigPath)).toBe(false)
    expect(readHooksJson(overrideConfigPath)?.hooks?.stop?.[0]?.command).toBe('user-stop')

    expect(service.remove()).toMatchObject({
      state: 'not_installed',
      configPath: overrideConfigPath
    })
    expect(readHooksJson(overrideConfigPath)?.hooks).toEqual({
      stop: [{ command: 'user-stop' }]
    })
  })

  it('falls back to ~/.cursor/hooks.json when CURSOR_CONFIG_DIR is relative', () => {
    const defaultConfigPath = join(homeDir, '.cursor', 'hooks.json')
    vi.stubEnv('CURSOR_CONFIG_DIR', 'relative/cursor')

    const service = new CursorHookService()
    expect(service.install()).toMatchObject({
      state: 'installed',
      configPath: defaultConfigPath
    })
    expect(existsSync(join(process.cwd(), 'relative', 'cursor', 'hooks.json'))).toBe(false)
  })
})

describe('CursorHookService Windows upgrade, refresh, and cleanup', () => {
  let homeDir: string

  beforeEach(() => {
    homeDir = mkdtempSync(join(tmpdir(), 'orca-cursor-win-'))
    homedirMock.mockReturnValue(homeDir)
    vi.stubEnv('CURSOR_CONFIG_DIR', '')
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
  })

  afterEach(() => {
    vi.unstubAllEnvs()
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
