import { win32 } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type {
  HookCommandConfig,
  HooksConfig
} from '../../agent-hooks/installation/configuration/hook-config-schema'
import {
  getInstalledManagedEventHookForms,
  getManagedEventHook,
  getPosixManagedEventHook
} from './claude-managed-event-hook'
import { getClaudeManagedHookPlan } from './claude-managed-hook-events'
import {
  applyManagedHooks,
  CLAUDE_HOOK_SETTINGS,
  findManagedEventHookForms,
  OPENCLAUDE_HOOK_SETTINGS,
  removeManagedHooks,
  type ClaudeCompatibleHookSettings
} from './hook-settings'
import {
  POSIX_HOOK_ASYNC_FLAG,
  POSIX_PANE_EARLY_EXIT_PREFIXES
} from '../../agent-hooks/installation/commands/posix-hook-command'
import {
  POSIX_HOOK_NEUTRAL_JSON_EXEC_DRAIN_COMMAND,
  POSIX_HOOK_STDIN_DRAIN_COMMAND
} from '../../agent-hooks/installation/scripts/hook-stdin-contract'
import { HOOK_PARENT_CAPTURE } from '../../agent-hooks/installation/scripts/hook-process-capture'

const hostPlatform = Object.getOwnPropertyDescriptor(process, 'platform')
const plan = getClaudeManagedHookPlan('2.1.139')
const QWEN_SETTINGS: ClaudeCompatibleHookSettings = {
  configDirName: '.qwen',
  scriptBaseName: 'qwen-code-hook',
  usesWindowsCompatLauncher: true,
  windowsHookShell: 'powershell'
}
const PROFILES = [
  'C:\\Users\\dev',
  'C:\\Users\\Jane Doe',
  'C:\\Users\\Jane & Doe',
  'C:\\Users\\José'
]
// Every Windows form Orca writes: exec form, Claude before exec form, no exe, PowerShell shell.
const FORMS = [
  { name: 'exec form', settings: CLAUDE_HOOK_SETTINGS, exe: true, execForm: true },
  { name: 'pre-exec-form Claude', settings: CLAUDE_HOOK_SETTINGS, exe: true, execForm: false },
  { name: 'missing exe', settings: CLAUDE_HOOK_SETTINGS, exe: false, execForm: true },
  { name: 'Qwen PowerShell', settings: QWEN_SETTINGS, exe: false, execForm: false }
]

describe('Windows Claude-compatible hook ownership', () => {
  beforeEach(() => Object.defineProperty(process, 'platform', { value: 'win32' }))
  afterEach(() => hostPlatform && Object.defineProperty(process, 'platform', hostPlatform))

  it.each(FORMS.flatMap((form) => PROFILES.map((profile) => ({ ...form, profile }))))(
    'keeps one Orca entry per event across installs and removes it: $name, $profile',
    ({ settings, exe, execForm, profile }) => {
      const agentHooks = win32.join(profile, '.orca', 'agent-hooks')
      const scriptFileName = `${settings.scriptBaseName}.cmd`
      const scriptPath = win32.join(agentHooks, scriptFileName)
      const exePath = win32.join(agentHooks, 'orca-agent-hook.exe')
      const hookFor = (eventName: string): HookCommandConfig =>
        getManagedEventHook(eventName, scriptPath, settings, exe ? exePath : null, { execForm })
      const install = (config: HooksConfig): HooksConfig =>
        applyManagedHooks(config, hookFor, scriptFileName, plan, false)
      // Orca never writes these invocations of its exe, so they stay with the user.
      const userHooks: HookCommandConfig[] = [
        { type: 'command', command: exePath, args: ['claude', scriptPath, '--log'] },
        { type: 'command', command: exePath, args: ['codex', scriptPath] },
        { type: 'command', command: exePath, args: ['claude', win32.join(profile, 'mine.cmd')] }
      ]
      const userDefinitions = userHooks.map((hook) => ({ hooks: [hook] }))
      // Earlier builds left one copy per install.
      const piled = { hooks: [hookFor('PostToolUse')] }

      const installed = install(
        install(install({ hooks: { PostToolUse: [...userDefinitions, piled, piled] } }))
      )

      for (const { eventName } of plan.install) {
        const hooks = installed.hooks?.[eventName]?.flatMap((definition) => definition.hooks ?? [])
        const user = eventName === 'PostToolUse' ? userHooks : []
        expect(hooks).toEqual([...user, expect.objectContaining(hookFor(eventName))])
      }
      expect(removeManagedHooks(installed, scriptFileName).config.hooks).toEqual({
        PostToolUse: userDefinitions
      })
    }
  )
})

describe('POSIX Claude-compatible async PermissionRequest ownership', () => {
  beforeEach(() => Object.defineProperty(process, 'platform', { value: 'linux' }))
  afterEach(() => hostPlatform && Object.defineProperty(process, 'platform', hostPlatform))

  it.each(
    [CLAUDE_HOOK_SETTINGS, OPENCLAUDE_HOOK_SETTINGS, QWEN_SETTINGS].flatMap((settings) =>
      [true, false].map((remote) => ({ settings, remote }))
    )
  )(
    'keeps the async opt-in in one entry and removes it: $settings.scriptBaseName, remote=$remote',
    ({ settings, remote }) => {
      const scriptFileName = `${settings.scriptBaseName}.sh`
      const scriptPath = `/home/dev/.orca/agent-hooks/${scriptFileName}`
      const hookFor = (eventName: string): HookCommandConfig =>
        remote
          ? getPosixManagedEventHook(eventName, scriptPath)
          : getManagedEventHook(eventName, scriptPath, settings)
      const install = (config: HooksConfig): HooksConfig =>
        applyManagedHooks(config, hookFor, scriptFileName, plan, true)
      const userDefinition = {
        hooks: [{ type: 'command' as const, command: '/home/dev/bin/guard.sh' }]
      }
      const optedIn = { hooks: [{ ...hookFor('PermissionRequest'), async: true }] }

      const installed = install(
        install({ hooks: { PermissionRequest: [userDefinition, optedIn] } })
      )

      const hooks = installed.hooks?.PermissionRequest?.flatMap((d) => d.hooks ?? [])
      const installedAsync = hooks?.[1]
      expect(hooks).toEqual([
        userDefinition.hooks[0],
        expect.objectContaining({
          async: true,
          timeout: 10
        })
      ])
      // Pane guard must precede the async export so outside-Orca runs exit before exporting.
      const exitPrefix = POSIX_PANE_EARLY_EXIT_PREFIXES.find((p) =>
        installedAsync?.command.startsWith(p)
      )
      expect(exitPrefix).toBeDefined()
      expect(
        installedAsync?.command.slice(exitPrefix!.length).startsWith(POSIX_HOOK_ASYNC_FLAG)
      ).toBe(true)
      expect(removeManagedHooks(installed, scriptFileName).config.hooks).toEqual({
        PermissionRequest: [userDefinition]
      })
    }
  )

  it('migrates historical pre-early-exit Claude POSIX entries (old -> current -> no-op -> uninstall)', () => {
    const scriptFileName = 'claude-hook.sh'
    const scriptPath = `/home/dev/.orca/agent-hooks/${scriptFileName}`
    const hookFor = (eventName: string): HookCommandConfig =>
      getManagedEventHook(eventName, scriptPath, CLAUDE_HOOK_SETTINGS)
    const currentStop = hookFor('Stop').command
    const exitPrefix = POSIX_PANE_EARLY_EXIT_PREFIXES.find((p) => currentStop.startsWith(p))!
    const oldExecDrain = currentStop.slice(exitPrefix.length)
    const oldNonExecDrain = oldExecDrain.replaceAll(
      POSIX_HOOK_NEUTRAL_JSON_EXEC_DRAIN_COMMAND,
      `${POSIX_HOOK_STDIN_DRAIN_COMMAND}; printf '{}\\n'`
    )
    const oldPostCompact = `if [ -n "\${ORCA_PANE_KEY-}\${ORCA_AGENT_PANE-}" ] && [ -n "\${HOME-}" ] && [ -f "\${HOME-}/.orca/agent-hooks/claude-hook.sh" ] && [ -r "\${HOME-}/.orca/agent-hooks/claude-hook.sh" ] && [ -x "\${HOME-}/.orca/agent-hooks/claude-hook.sh" ]; then ${HOOK_PARENT_CAPTURE}/bin/sh "\${HOME-}/.orca/agent-hooks/claude-hook.sh"; else ${POSIX_HOOK_STDIN_DRAIN_COMMAND}; fi`
    const oldAsyncPerm = `${POSIX_HOOK_ASYNC_FLAG}${oldExecDrain}`
    const userHook = { type: 'command' as const, command: '/home/dev/bin/user-guard.sh' }

    const legacyConfig: HooksConfig = {
      hooks: {
        Stop: [{ hooks: [userHook, { type: 'command', command: oldNonExecDrain }] }],
        PreToolUse: [
          { hooks: [{ type: 'command', command: oldExecDrain }] },
          { hooks: [{ type: 'command', command: currentStop }] }
        ],
        PermissionRequest: [
          { hooks: [{ type: 'command', command: oldAsyncPerm, async: true, timeout: 10 }] }
        ],
        PostCompact: [{ hooks: [{ type: 'command', command: oldPostCompact }] }]
      }
    }

    // Historical forms are not accepted as current installed forms.
    const beforeCheck = findManagedEventHookForms(
      legacyConfig,
      ['Stop', 'PermissionRequest', 'PostCompact'],
      (eventName) =>
        getInstalledManagedEventHookForms(eventName, scriptPath, CLAUDE_HOOK_SETTINGS, null)
    )
    expect(beforeCheck.missing).toEqual(['Stop', 'PermissionRequest', 'PostCompact'])

    // Migrate old -> current; duplicates collapse, user hooks and async opt-in survive.
    const migrated = applyManagedHooks(legacyConfig, hookFor, scriptFileName, plan, true)
    const afterCheck = findManagedEventHookForms(
      migrated,
      plan.install.map((e) => e.eventName),
      (eventName) =>
        getInstalledManagedEventHookForms(eventName, scriptPath, CLAUDE_HOOK_SETTINGS, null)
    )
    expect(afterCheck.missing).toEqual([])
    expect(migrated.hooks?.Stop?.flatMap((d) => d.hooks ?? [])).toEqual([
      userHook,
      expect.objectContaining({ command: currentStop })
    ])
    expect(migrated.hooks?.PreToolUse?.flatMap((d) => d.hooks ?? [])).toHaveLength(1)
    expect(migrated.hooks?.PermissionRequest?.flatMap((d) => d.hooks ?? [])).toEqual([
      expect.objectContaining({ async: true, timeout: 10 })
    ])

    // Reinstall is a byte-identical no-op.
    const reinstalled = applyManagedHooks(migrated, hookFor, scriptFileName, plan, true)
    expect(reinstalled).toEqual(migrated)

    // Uninstall removes every managed entry and preserves user hooks.
    const removed = removeManagedHooks(reinstalled, scriptFileName)
    expect(removed.changed).toBe(true)
    expect(removed.config.hooks).toEqual({ Stop: [{ hooks: [userHook] }] })
  })
})
