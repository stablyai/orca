import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import type * as NodeOs from 'node:os'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createManagedCommandMatcher } from '../agent-hooks/installation/commands/managed-hook-command-matching'
import { wrapWindowsHookCommand } from '../agent-hooks/installation/commands/windows-hook-command'
import type { HookDefinition } from '../agent-hooks/installation/configuration/hook-config-schema'
import { readHooksJson } from '../agent-hooks/installation/configuration/hooks-json-read'
import { writeHooksJson } from '../agent-hooks/installation/configuration/hooks-json-write'
import { localDiskSftp } from '../agent-hooks/installation/remote/local-disk-sftp.test-fixture'
import {
  COPILOT_HOOKS,
  getManagedCommand,
  getManagedHookDefinition,
  getPosixManagedCommand
} from './copilot-managed-hook-definitions'
import { getManagedScriptPath } from './copilot-managed-script'
import * as fileContentObservation from '../filesystem/file-content-observation'
import { CopilotHookService } from './hook-service'

const { homedirMock } = vi.hoisted(() => ({ homedirMock: vi.fn<() => string>() }))

vi.mock('node:os', async (original) => ({
  ...(await original<typeof NodeOs>()),
  homedir: homedirMock
}))

// The keys and command event names of every orca.json written before native keys.
const LEGACY_EVENTS =
  'SessionStart SessionEnd UserPromptSubmit PreToolUse PostToolUse PostToolUseFailure subagentStart SubagentStop PreCompact Stop ErrorOccurred PermissionRequest Notification'.split(
    ' '
  )
const NATIVE_KEYS =
  'agentStop errorOccurred notification permissionRequest postToolUse postToolUseFailure preCompact preToolUse sessionEnd sessionStart subagentStart subagentStop userPromptSubmitted'.split(
    ' '
  )
const USER_HOOK: HookDefinition = { type: 'command', bash: 'echo mine', timeoutSec: 3 }

let home: string

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'orca-copilot-hooks-'))
  homedirMock.mockReturnValue(home)
  vi.stubEnv('COPILOT_HOME', '')
})

afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(home, { recursive: true, force: true })
})

function writeLegacyConfig(
  configPath: string,
  definitionFor: (event: string) => HookDefinition
): void {
  writeHooksJson(configPath, {
    version: 1,
    hooks: {
      ...Object.fromEntries(LEGACY_EVENTS.map((event) => [event, [definitionFor(event)]])),
      Stop: [USER_HOOK, definitionFor('Stop')]
    }
  })
}

function expectNativeHooks(configPath: string): void {
  const hooks = readHooksJson(configPath)?.hooks ?? {}
  expect(Object.keys(hooks).sort()).toEqual([...NATIVE_KEYS, 'Stop'].sort())
  expect(hooks.Stop).toEqual([USER_HOOK])
  for (const key of NATIVE_KEYS) {
    expect(hooks[key]).toHaveLength(1)
  }
}

it('moves managed hooks to native keys once, keeps user hooks, and removes only its own', () => {
  const configPath = join(home, '.copilot', 'hooks', 'orca.json')
  writeLegacyConfig(configPath, (event) =>
    getManagedHookDefinition(getManagedCommand(getManagedScriptPath(), event))
  )

  const service = new CopilotHookService()
  expect(service.install().state).toBe('installed')
  expect(service.install().state).toBe('installed')
  expectNativeHooks(configPath)

  expect(service.remove().state).toBe('not_installed')
  expect(readHooksJson(configPath)?.hooks).toEqual({ Stop: [USER_HOOK] })
})

it('moves managed hooks to native keys on SSH and WSL hosts', async () => {
  const configPath = join(home, '.copilot', 'hooks', 'orca.json')
  const scriptPath = `${home.replaceAll('\\', '/')}/.orca/agent-hooks/copilot-hook.sh`
  writeLegacyConfig(configPath, (event) => ({
    type: 'command',
    bash: getPosixManagedCommand(scriptPath, event),
    timeoutSec: 5
  }))

  const status = await new CopilotHookService().installRemote(localDiskSftp(), home)
  expect(status.state).toBe('installed')
  expectNativeHooks(configPath)
})

it('still owns every Windows command an earlier version installed', () => {
  const isManaged = createManagedCommandMatcher('copilot-hook.cmd')
  const command = (event: string) =>
    `C:\\Windows\\System32\\cmd.exe /d /c C:\\Users\\dev\\.orca\\agent-hooks\\copilot-hook.cmd ${event}`

  expect(LEGACY_EVENTS.filter((event) => !isManaged(command(event)))).toEqual([])
})

it('keeps a custom PowerShell handler that passes its event to a user script', () => {
  const configPath = join(home, '.copilot', 'hooks', 'orca.json')
  const script =
    "if (Test-Path -LiteralPath 'D:\\tools\\agent-hooks\\copilot-hook.cmd' -PathType Leaf) { & 'D:\\tools\\agent-hooks\\copilot-hook.cmd' 'Stop'; exit $LASTEXITCODE }"
  const encoded = `powershell.exe -NoProfile -EncodedCommand ${Buffer.from(script, 'utf16le').toString('base64')}`
  const custom: HookDefinition[] = [script, encoded].map((powershell) => ({
    type: 'command',
    powershell
  }))
  writeHooksJson(configPath, { version: 1, hooks: { agentStop: custom } })

  const service = new CopilotHookService()
  expect(service.install().state).toBe('installed')
  expect(readHooksJson(configPath)?.hooks?.agentStop).toEqual([...custom, expect.anything()])

  expect(service.remove().state).toBe('not_installed')
  expect(readHooksJson(configPath)?.hooks).toEqual({ agentStop: custom })
})

it('emits native Windows backslash commands for Copilot and replaces slash-form entries on reinstall', () => {
  const platformSpy = vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
  vi.stubEnv('SystemRoot', 'C:\\Windows')
  vi.stubEnv('WINDIR', '')
  try {
    const isManaged = createManagedCommandMatcher('copilot-hook.cmd')

    const plainPath = 'C:\\Users\\dev\\.orca\\agent-hooks\\copilot-hook.cmd'
    const plainPreTool = getManagedCommand(plainPath, 'PreToolUse')
    const plainSubagentStart = getManagedCommand(plainPath, 'subagentStart')
    expect(plainPreTool).toBe(
      'C:\\Windows\\System32\\cmd.exe /d /c C:\\Users\\dev\\.orca\\agent-hooks\\copilot-hook.cmd PreToolUse'
    )
    expect(plainSubagentStart).toBe(
      'C:\\Windows\\System32\\cmd.exe /d /c C:\\Users\\dev\\.orca\\agent-hooks\\copilot-hook.cmd subagentStart'
    )
    expect(isManaged(plainPreTool)).toBe(true)
    expect(isManaged(plainSubagentStart)).toBe(true)

    const fallbackPaths = [
      'C:\\Users\\Jane Doe\\.orca\\agent-hooks\\copilot-hook.cmd',
      'C:\\Users\\José\\.orca\\agent-hooks\\copilot-hook.cmd',
      'C:\\Users\\A&B\\.orca\\agent-hooks\\copilot-hook.cmd',
      'C:\\Users\\100%dev\\.orca\\agent-hooks\\copilot-hook.cmd'
    ]
    for (const scriptPath of fallbackPaths) {
      const expectedDefault = wrapWindowsHookCommand(scriptPath, {
        ORCA_COPILOT_HOOK_EVENT: 'PreToolUse'
      })
      const encodedPayload = expectedDefault.split(' -EncodedCommand ')[1]
      expect(expectedDefault).toBe(
        `C:/Windows/System32/WindowsPowerShell/v1.0/powershell.exe -NoProfile -EncodedCommand ${encodedPayload}`
      )

      const command = getManagedCommand(scriptPath, 'PreToolUse')
      expect(command).toBe(
        `C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe -NoProfile -EncodedCommand ${encodedPayload}`
      )
      expect(isManaged(command)).toBe(true)
    }

    for (const unsafeRoot of ['C:\\Win&Dir', 'C:\\Win Dir']) {
      vi.stubEnv('SystemRoot', unsafeRoot)
      const slashRoot = unsafeRoot.replaceAll('\\', '/')
      expect(getManagedCommand(plainPath, 'PreToolUse')).toBe(
        `${slashRoot}/System32/cmd.exe /d /c C:/Users/dev/.orca/agent-hooks/copilot-hook.cmd PreToolUse`
      )
      expect(getManagedCommand(fallbackPaths[0], 'PreToolUse')).toBe(
        wrapWindowsHookCommand(fallbackPaths[0], { ORCA_COPILOT_HOOK_EVENT: 'PreToolUse' })
      )
    }
    vi.stubEnv('SystemRoot', 'C:\\Windows')

    const configPath = join(home, '.copilot', 'hooks', 'orca.json')
    const userWinHook: HookDefinition = { type: 'command', powershell: 'echo mine', timeoutSec: 3 }
    const siblingArgsHook: HookDefinition = {
      type: 'command',
      powershell:
        'C:/Windows/System32/cmd.exe /d /c C:/Users/dev/.orca/agent-hooks/copilot-hook.cmd PreToolUse',
      args: ['--keep']
    }
    const oldSlashDirect =
      'C:/Windows/System32/cmd.exe /d /c C:/Users/dev/.orca/agent-hooks/copilot-hook.cmd PreToolUse'
    const oldSlashEncoded = wrapWindowsHookCommand(fallbackPaths[0], {
      ORCA_COPILOT_HOOK_EVENT: 'Stop'
    })
    writeHooksJson(configPath, {
      version: 1,
      hooks: {
        SessionStart: [
          {
            type: 'command',
            powershell:
              'C:/Windows/System32/cmd.exe /d /c C:/Users/dev/.orca/agent-hooks/copilot-hook.cmd SessionStart',
            timeoutSec: 5
          }
        ],
        preToolUse: [
          { type: 'command', powershell: oldSlashDirect, timeoutSec: 5 },
          siblingArgsHook
        ],
        agentStop: [userWinHook, { type: 'command', powershell: oldSlashEncoded, timeoutSec: 5 }]
      }
    })

    const service = new CopilotHookService()
    expect(service.getStatus().state).toBe('partial')
    expect(service.install().state).toBe('installed')
    expect(service.install().state).toBe('installed')

    const hooks = readHooksJson(configPath)?.hooks ?? {}
    expect(Object.keys(hooks).sort()).toEqual([...NATIVE_KEYS].sort())
    expect(hooks.preToolUse).toEqual([
      siblingArgsHook,
      getManagedHookDefinition(getManagedCommand(getManagedScriptPath(), 'PreToolUse'))
    ])
    expect(hooks.agentStop).toEqual([
      userWinHook,
      getManagedHookDefinition(getManagedCommand(getManagedScriptPath(), 'Stop'))
    ])
    for (const key of NATIVE_KEYS) {
      const entries = hooks[key] ?? []
      expect(entries).toHaveLength(key === 'preToolUse' || key === 'agentStop' ? 2 : 1)
      expect(entries.at(-1)?.powershell).toMatch(/^C:\\Windows\\System32\\/)
    }

    expect(service.remove().state).toBe('not_installed')
    expect(readHooksJson(configPath)?.hooks).toEqual({
      preToolUse: [siblingArgsHook],
      agentStop: [userWinHook]
    })
  } finally {
    platformSpy.mockRestore()
  }
})

it('preserves existing Windows entries when .copilot/settings.json lists disabledHooks or cannot be read', () => {
  const platformSpy = vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
  vi.stubEnv('SystemRoot', 'C:\\Windows')
  vi.stubEnv('WINDIR', '')
  const readSpy = vi.spyOn(fileContentObservation, 'readObservedFileSync')
  try {
    const configPath = join(home, '.copilot', 'hooks', 'orca.json')
    const settingsPath = join(home, '.copilot', 'settings.json')
    const settingsReadCount = () =>
      readSpy.mock.calls.filter(([filePath]) => filePath === settingsPath).length
    const userWinHook: HookDefinition = { type: 'command', powershell: 'echo mine', timeoutSec: 3 }
    const scriptPath = getManagedScriptPath()
    const priorEntries = Object.fromEntries(
      COPILOT_HOOKS.map(({ configKey, eventName }) => {
        const legacy = getManagedHookDefinition(
          wrapWindowsHookCommand(scriptPath, { ORCA_COPILOT_HOOK_EVENT: eventName })
        )
        return [configKey, configKey === 'agentStop' ? [userWinHook, legacy] : [legacy]]
      })
    )

    const service = new CopilotHookService()

    // New install gets new backslash paths even when settings.json lists disabledHooks, without reading it.
    mkdirSync(join(home, '.copilot'), { recursive: true })
    const disabledSettings = JSON.stringify({ disabledHooks: ['3a62591f'] }, null, 2)
    writeFileSync(settingsPath, disabledSettings)
    readSpy.mockClear()
    expect(service.install().state).toBe('installed')
    expect(settingsReadCount()).toBe(0)
    for (const key of NATIVE_KEYS) {
      expect(readHooksJson(configPath)?.hooks?.[key]?.[0]?.powershell).toMatch(
        /^C:\\Windows\\System32\\/
      )
    }
    readSpy.mockClear()
    expect(service.getStatus().state).toBe('installed')
    expect(settingsReadCount()).toBe(0)

    // Existing main slash-form entries are left untouched and counted installed when disabledHooks is non-empty.
    writeHooksJson(configPath, { version: 1, hooks: priorEntries })
    readSpy.mockClear()
    expect(service.getStatus().state).toBe('installed')
    expect(settingsReadCount()).toBe(1)

    readSpy.mockClear()
    expect(service.install().state).toBe('installed')
    expect(settingsReadCount()).toBe(1)
    expect(readHooksJson(configPath)?.hooks).toEqual(priorEntries)
    expect(readFileSync(settingsPath, 'utf8')).toBe(disabledSettings)

    // Missing events still get new paths while existing entries stay untouched.
    const { notification: _omitted, ...partialPriorEntries } = priorEntries
    writeHooksJson(configPath, { version: 1, hooks: partialPriorEntries })
    expect(service.getStatus().state).toBe('partial')
    readSpy.mockClear()
    expect(service.install().state).toBe('installed')
    expect(settingsReadCount()).toBe(1)
    const afterPartial = readHooksJson(configPath)?.hooks ?? {}
    expect(afterPartial.notification).toEqual([
      getManagedHookDefinition(getManagedCommand(scriptPath, 'Notification'))
    ])
    for (const [key, defs] of Object.entries(partialPriorEntries)) {
      expect(afterPartial[key]).toEqual(defs)
    }

    // Malformed or unreadable settings.json also preserves existing entries.
    writeHooksJson(configPath, { version: 1, hooks: priorEntries })
    writeFileSync(settingsPath, '{not valid json')
    expect(service.getStatus().state).toBe('installed')
    expect(service.install().state).toBe('installed')
    expect(readHooksJson(configPath)?.hooks).toEqual(priorEntries)

    rmSync(settingsPath)
    mkdirSync(settingsPath)
    expect(service.getStatus().state).toBe('installed')
    expect(service.install().state).toBe('installed')
    expect(readHooksJson(configPath)?.hooks).toEqual(priorEntries)
    rmSync(settingsPath, { recursive: true, force: true })

    // Removal still cleans up preserved slash-form entries while keeping user hooks.
    expect(service.remove().state).toBe('not_installed')
    expect(readHooksJson(configPath)?.hooks).toEqual({ agentStop: [userWinHook] })

    // Empty disabledHooks allows upgrading existing slash-form entries to the new backslash paths.
    writeHooksJson(configPath, { version: 1, hooks: priorEntries })
    writeFileSync(settingsPath, JSON.stringify({ disabledHooks: [] }))
    readSpy.mockClear()
    expect(service.getStatus().state).toBe('partial')
    expect(settingsReadCount()).toBe(1)
    readSpy.mockClear()
    expect(service.install().state).toBe('installed')
    expect(settingsReadCount()).toBe(1)
    for (const key of NATIVE_KEYS) {
      expect(readHooksJson(configPath)?.hooks?.[key]?.at(-1)?.powershell).toMatch(
        /^C:\\Windows\\System32\\/
      )
    }
  } finally {
    readSpy.mockRestore()
    platformSpy.mockRestore()
  }
})
