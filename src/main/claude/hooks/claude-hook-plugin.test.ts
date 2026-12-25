import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import type * as NodeOs from 'node:os'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CLAUDE_MANAGED_HOOK_COMMAND_PATTERN } from '../../../shared/agent-hook-listener/providers/claude/claude-hook-plugin'
import { setAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { isPlainRecord } from '../../../shared/validation/plain-record'
import {
  createManagedCommandMatcher,
  hookHasManagedCommand
} from '../../agent-hooks/installation/commands/managed-hook-command-matching'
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
  getManagedScriptFileName,
  getRemoteManagedEventCommand,
  getWindowsManagedLifecycleHook
} from './hook-settings'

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
  'PostToolUse',
  'PreToolUse',
  'SessionStart',
  'Stop',
  'SubagentStop',
  'UserPromptSubmit'
]

function managedEventsIn(hooks: Record<string, HookDefinition[]>): string[] {
  const isManaged = createManagedCommandMatcher(getManagedScriptFileName())
  return Object.entries(hooks)
    .filter(
      ([, definitions]) =>
        Array.isArray(definitions) &&
        definitions.some(
          (definition) =>
            isPlainRecord(definition) &&
            Array.isArray(definition.hooks) &&
            definition.hooks.some((hook) => hookHasManagedCommand(hook, isManaged))
        )
    )
    .map(([eventName]) => eventName)
    .sort()
}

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
    mkdirSync(settingsDir, { recursive: true })
    writeFileSync(
      settingsPath,
      JSON.stringify({
        hooks: {
          UserPromptSubmit: [userPromptDef],
          PermissionRequest: [userPermDef]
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
    expect(Object.keys(freshUnknown.plugin).sort()).toEqual(CORE_EVENTS)
    expect(Object.keys(freshUnknown.plugin).sort()).toEqual(managedEventsIn(freshUnknown.settings))
    expect(freshUnknown.plugin.PermissionRequest).toBeUndefined()

    const knownNew = await publish('2.1.325')
    expect(Object.keys(knownNew.plugin)).toHaveLength(16)
    expect(Object.keys(knownNew.plugin).sort()).toEqual(managedEventsIn(knownNew.settings))
    expect(knownNew.plugin.PermissionRequest).toHaveLength(1)
    expect(knownNew.plugin.PermissionRequest?.[0]?.hooks).toHaveLength(1)
    expect(knownNew.plugin.UserPromptSubmit?.[0]?.hooks?.[0]?.async).toBe(true)

    const afterUnknown = await publish()
    expect(Object.keys(afterUnknown.plugin)).toHaveLength(16)
    expect(Object.keys(afterUnknown.plugin).sort()).toEqual(managedEventsIn(afterUnknown.settings))
    expect(afterUnknown.plugin.PermissionRequest).toEqual(knownNew.plugin.PermissionRequest)
    expect(afterUnknown.plugin.UserPromptSubmit?.[0]?.hooks?.[0]?.async).toBe(true)

    const knownOld = await publish('1.0.64')
    expect(Object.keys(knownOld.plugin).sort()).toEqual(CORE_EVENTS)
    expect(Object.keys(knownOld.plugin).sort()).toEqual(managedEventsIn(knownOld.settings))
    expect(knownOld.plugin.PermissionRequest).toBeUndefined()
    expect(knownOld.settings.PermissionRequest).toEqual([userPermDef])
    expect(knownOld.plugin.UserPromptSubmit?.[0]?.hooks?.[0]?.async).toBeUndefined()

    claudeHookService.remove()
    await vi.waitFor(() => {
      expect(existsSync(pluginDir)).toBe(false)
    })
    expect(managedEventsIn(readHooksJson(settingsPath)?.hooks ?? {})).toEqual([])
    expect(readHooksJson(settingsPath)?.hooks?.PermissionRequest).toEqual([userPermDef])
  })
})
