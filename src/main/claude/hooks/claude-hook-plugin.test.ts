import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import type * as NodeOs from 'node:os'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CLAUDE_MANAGED_HOOK_COMMAND_PATTERN } from '../../../shared/agent-hook-listener/providers/claude/claude-hook-plugin'
import { setAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { wrapWindowsDirectCmdHookCommand } from '../../agent-hooks/installation/commands/windows-direct-cmd-hook-command'
import type { HookDefinition } from '../../agent-hooks/installation/configuration/hook-config-schema'
import { readHooksJson } from '../../agent-hooks/installation/configuration/hooks-json-read'

const { homedirMock } = vi.hoisted(() => ({ homedirMock: vi.fn<() => string>() }))

vi.mock('node:os', async () => {
  const actual = await vi.importActual<typeof NodeOs>('node:os')
  return { ...actual, homedir: homedirMock }
})

import { claudeHookService } from '../hook-service'
import { getClaudeHookPluginDir } from './claude-hook-plugin'
import {
  getManagedScriptPath,
  getRemoteManagedEventCommand,
  getWindowsManagedLifecycleHook
} from './hook-settings'
import { getManagedEventHook } from './claude-managed-event-hook'

// The pane's claude shell function greps settings.json text with this pattern so it never loads Orca's hooks twice.
const detects = (command: string): boolean =>
  new RegExp(CLAUDE_MANAGED_HOOK_COMMAND_PATTERN).test(
    JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command }] }] } }, null, 2)
  )

describe('CLAUDE_MANAGED_HOOK_COMMAND_PATTERN', () => {
  it('recognizes every command form Orca writes for Claude', () => {
    const posix = '/home/u/.orca/agent-hooks/claude-hook.sh'
    const nativeExe = 'C:\\Users\\u\\.orca\\agent-hooks\\orca-agent-hook.exe'
    const encoded = getWindowsManagedLifecycleHook(
      'C:\\Users\\Zoë & Co\\.orca\\agent-hooks\\claude-hook.cmd'
    ).command

    expect(encoded).toMatch(/^\S+powershell\.exe -NoProfile -EncodedCommand \S+$/)
    expect(detects(encoded)).toBe(true)
    expect(detects(getRemoteManagedEventCommand('Stop', posix))).toBe(true)
    expect(detects(getRemoteManagedEventCommand('PostCompact', posix))).toBe(true)
    expect(
      detects(
        getWindowsManagedLifecycleHook('C:\\Users\\u\\.orca\\agent-hooks\\claude-hook.cmd').command
      )
    ).toBe(true)
    expect(detects(`${wrapWindowsDirectCmdHookCommand(nativeExe)} claude`)).toBe(true)
    expect(detects(nativeExe)).toBe(true)
    expect(detects('C:\\Users\\u\\.orca\\agent-hooks\\claude-hook.cmd')).toBe(true)
  })

  it("leaves a user's own hooks alone", () => {
    expect(detects('/usr/local/bin/notify.sh --stop')).toBe(false)
    expect(detects('powershell.exe -NoProfile -EncodedCommand SQBuAHYAbwBrAGUA')).toBe(false)
  })
})

const CORE_EVENTS = [
  'SessionStart',
  'UserPromptSubmit',
  'Stop',
  'SubagentStop',
  'PreToolUse',
  'PostToolUse'
]

const ALL_EVENTS = [
  'SessionStart',
  'UserPromptSubmit',
  'Stop',
  'StopFailure',
  'SubagentStart',
  'SubagentStop',
  'TeammateIdle',
  'PreToolUse',
  'PostToolUse',
  'PostToolUseFailure',
  'PermissionRequest',
  'PostCompact',
  'Elicitation',
  'ElicitationResult',
  'SessionEnd',
  'PostToolBatch'
]

describe('ClaudeHookService plugin publication', () => {
  let home = ''

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'orca-claude-hook-plugin-'))
    homedirMock.mockReturnValue(home)
    setAppEnvironment({
      getPath: () => join(home, 'userData'),
      getAppPath: () => join(home, 'app'),
      getVersion: () => '0.0.0',
      isPackaged: () => false,
      onWillQuit: () => {},
      exit: () => {},
      getAppMetrics: () => []
    })
    vi.stubEnv('HOME', home)
    vi.stubEnv('USERPROFILE', home)
    vi.stubEnv('CLAUDE_CONFIG_DIR', '')
    vi.stubEnv('XDG_CONFIG_HOME', join(home, '.config'))
    vi.stubEnv('APPDATA', join(home, 'AppData', 'Roaming'))
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    rmSync(home, { recursive: true, force: true })
  })

  it('keeps installed managed events in the pane plugin across unknown probes and retires them on an old version', async () => {
    const settingsDir = join(home, '.claude')
    const settingsPath = join(settingsDir, 'settings.json')
    const pluginDir = getClaudeHookPluginDir(join(home, 'userData'))
    const pluginHooksPath = join(pluginDir, 'hooks', 'hooks.json')
    const userPromptDef: HookDefinition = {
      hooks: [{ type: 'command', command: '/home/dev/bin/prompt-log.sh' }]
    }
    const userPermDef: HookDefinition = {
      matcher: '*',
      hooks: [{ type: 'command', command: '/home/dev/bin/perm-log.sh' }]
    }
    const userLookalikePermDef: HookDefinition = {
      hooks: [{ type: 'command', command: '/home/dev/agent-hooks/claude-hook.sh' }]
    }
    const expectedPermHook = getManagedEventHook('PermissionRequest', getManagedScriptPath())
    const expectedStopHook = getManagedEventHook('Stop', getManagedScriptPath())
    mkdirSync(settingsDir, { recursive: true })
    writeFileSync(
      settingsPath,
      JSON.stringify({
        hooks: {
          UserPromptSubmit: [userPromptDef],
          PermissionRequest: [userPermDef, userLookalikePermDef]
        }
      })
    )

    const publish = async (claudeVersion?: string) => {
      rmSync(pluginHooksPath, { force: true })
      claudeHookService.install(claudeVersion === undefined ? {} : { claudeVersion })
      await vi.waitFor(() => {
        expect(existsSync(pluginHooksPath)).toBe(true)
      })
      return {
        settings: readHooksJson(settingsPath)?.hooks ?? {},
        plugin: readHooksJson(pluginHooksPath)?.hooks ?? {}
      }
    }

    const freshUnknown = await publish()
    expect(Object.keys(freshUnknown.plugin)).toEqual(CORE_EVENTS)
    expect(freshUnknown.plugin.Stop).toEqual([{ hooks: [expectedStopHook] }])
    expect(freshUnknown.plugin.PermissionRequest).toBeUndefined()
    expect(freshUnknown.settings.PermissionRequest).toEqual([userPermDef, userLookalikePermDef])

    const knownNew = await publish('2.1.325')
    expect(Object.keys(knownNew.plugin)).toEqual(ALL_EVENTS)
    expect(knownNew.plugin.PermissionRequest).toEqual([{ matcher: '*', hooks: [expectedPermHook] }])
    expect(knownNew.plugin.UserPromptSubmit?.[0]?.hooks?.[0]?.async).toBe(true)

    const afterUnknown = await publish()
    expect(Object.keys(afterUnknown.plugin)).toEqual(ALL_EVENTS)
    expect(afterUnknown.plugin.PermissionRequest).toEqual([
      { matcher: '*', hooks: [expectedPermHook] }
    ])
    expect(afterUnknown.plugin.UserPromptSubmit?.[0]?.hooks?.[0]?.async).toBe(true)

    const currentSettings = readHooksJson(settingsPath)
    writeFileSync(
      settingsPath,
      JSON.stringify({
        ...currentSettings,
        hooks: {
          ...currentSettings?.hooks,
          PermissionRequest: [
            userPermDef,
            {
              matcher: 99,
              command: 'user-script',
              foreignDefField: 'drop-me',
              hooks: [
                { type: 'command', command: '/home/dev/bin/perm-log.sh' },
                { ...expectedPermHook, async: false, foreignHookField: 'drop-me' },
                { type: 'prompt', command: expectedPermHook.command, prompt: 'ignore me' }
              ]
            },
            userLookalikePermDef
          ]
        }
      })
    )
    const mixedUnknown = await publish()
    expect(Object.keys(mixedUnknown.plugin)).toEqual(ALL_EVENTS)
    expect(mixedUnknown.plugin.PermissionRequest).toEqual([
      { matcher: '*', hooks: [{ ...expectedPermHook, async: false }] }
    ])

    writeFileSync(
      settingsPath,
      JSON.stringify({
        ...readHooksJson(settingsPath),
        hooks: {
          ...readHooksJson(settingsPath)?.hooks,
          PermissionRequest: [userPermDef, { matcher: '*', hooks: [expectedPermHook] }]
        }
      })
    )
    const knownOld = await publish('1.0.64')
    expect(Object.keys(knownOld.plugin)).toEqual(CORE_EVENTS)
    expect(knownOld.plugin.PermissionRequest).toBeUndefined()
    expect(knownOld.settings.PermissionRequest).toEqual([userPermDef])
    expect(knownOld.plugin.UserPromptSubmit?.[0]?.hooks?.[0]?.async).toBeUndefined()

    claudeHookService.remove()
    await vi.waitFor(() => {
      expect(existsSync(pluginDir)).toBe(false)
    })
    expect(readHooksJson(settingsPath)?.hooks).toEqual({
      UserPromptSubmit: [userPromptDef],
      PermissionRequest: [userPermDef]
    })
  })
})
