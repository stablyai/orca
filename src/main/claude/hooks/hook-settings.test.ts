import { win32 } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type {
  HookCommandConfig,
  HooksConfig
} from '../../agent-hooks/installation/configuration/hook-config-schema'
import {
  eventHookFor,
  getManagedEventHook,
  getPosixManagedEventHook,
  hasInstalledExecFormHooks
} from './claude-managed-event-hook'
import { getClaudeManagedHookPlan } from './claude-managed-hook-events'
import {
  applyManagedHooks,
  CLAUDE_HOOK_SETTINGS,
  getManagedScriptPath,
  OPENCLAUDE_HOOK_SETTINGS,
  removeManagedHooks,
  type ClaudeCompatibleHookSettings
} from './hook-settings'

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

  // `%` takes the caret-escaped path through the cmd.exe guard and back.
  it.each([...PROFILES, 'C:\\Users\\100%\\x'])(
    'replaces the cmd.exe-guarded entry with a direct exe launch (#56781): %s',
    (profile) => {
      const agentHooks = win32.join(profile, '.orca', 'agent-hooks')
      const scriptPath = win32.join(agentHooks, 'claude-hook.cmd')
      const exePath = win32.join(agentHooks, 'orca-agent-hook.exe')
      const formFor =
        (cmdGuard: boolean) =>
        (eventName: string): HookCommandConfig =>
          getManagedEventHook(eventName, scriptPath, CLAUDE_HOOK_SETTINGS, exePath, {
            execForm: true,
            cmdGuard
          })
      const guarded = applyManagedHooks({}, formFor(true), 'claude-hook.cmd', plan, false)

      const installed = applyManagedHooks(guarded, formFor(false), 'claude-hook.cmd', plan, false)

      for (const { eventName } of plan.install) {
        // The fixture must really be the old cmd.exe wrapper, or the migration proves nothing.
        expect(guarded.hooks?.[eventName]?.[0]?.hooks?.[0]?.command).toMatch(/\\cmd\.exe$/i)
        const hooks = installed.hooks?.[eventName]?.flatMap((definition) => definition.hooks ?? [])
        expect(hooks).toEqual([
          expect.objectContaining({ command: exePath, args: ['claude', scriptPath] })
        ])
      }
    }
  )

  describe('when the Claude version probe fails', () => {
    const agentHooks = win32.join('C:\\Users\\dev', '.orca', 'agent-hooks')
    const scriptPath = win32.join(agentHooks, 'claude-hook.cmd')
    const exePath = win32.join(agentHooks, 'orca-agent-hook.exe')
    const events = plan.install.map((event) => event.eventName)
    const install = (config: HooksConfig, execForm: boolean, cmdGuard = false): HooksConfig =>
      applyManagedHooks(
        config,
        (eventName) =>
          getManagedEventHook(eventName, scriptPath, CLAUDE_HOOK_SETTINGS, exePath, {
            execForm,
            cmdGuard
          }),
        'claude-hook.cmd',
        plan,
        false
      )
    const keepsExecForm = (config: HooksConfig): boolean =>
      hasInstalledExecFormHooks(config, events, scriptPath, CLAUDE_HOOK_SETTINGS, exePath)

    it('picks the shell form on a fresh install', () => {
      expect(keepsExecForm({})).toBe(false)
    })

    it('picks the shell form over existing shell-form entries', () => {
      expect(keepsExecForm(install({}, false))).toBe(false)
    })

    it('keeps existing exec-form entries and leaves the settings unchanged', () => {
      const installed = install({}, true)

      expect(keepsExecForm(installed)).toBe(true)
      expect(install(installed, keepsExecForm(installed))).toEqual(installed)
    })

    it('keeps exec form for cmd.exe-wrapped entries, migrating them to the direct form', () => {
      const guarded = install({}, true, true)

      expect(keepsExecForm(guarded)).toBe(true)
      expect(install(guarded, keepsExecForm(guarded))).toEqual(install({}, true))
    })

    it('decides the install form from the version, or from the installed entries without one', () => {
      const managedScript = getManagedScriptPath(CLAUDE_HOOK_SETTINGS)
      const managedExe = win32.join(win32.dirname(managedScript), 'orca-agent-hook.exe')
      const hookFor = (config: HooksConfig, claudeVersion?: string): HookCommandConfig =>
        eventHookFor(config, plan, managedExe, CLAUDE_HOOK_SETTINGS, { claudeVersion })('Stop')
      const execEntry = getManagedEventHook(
        'Stop',
        managedScript,
        CLAUDE_HOOK_SETTINGS,
        managedExe,
        {
          execForm: true
        }
      )
      const execInstalled: HooksConfig = { hooks: { Stop: [{ hooks: [execEntry] }] } }

      expect(hookFor({}).args).toBeUndefined()
      expect(hookFor(execInstalled)).toEqual(execEntry)
      expect(hookFor({}, '2.1.139')).toEqual(execEntry)
      // A known older CLI ignores `args`, so a downgrade still returns to the shell form.
      expect(hookFor(execInstalled, '2.1.100').args).toBeUndefined()
    })

    it.each(['', '   ', 'wsl: Failed to translate the path'])(
      'treats an unparseable version %j like a missing one and rewrites nothing',
      (claudeVersion) => {
        const managedScript = getManagedScriptPath(CLAUDE_HOOK_SETTINGS)
        const managedExe = win32.join(win32.dirname(managedScript), 'orca-agent-hook.exe')
        const reinstall = (config: HooksConfig, version?: string): HooksConfig =>
          applyManagedHooks(
            config,
            eventHookFor(config, plan, managedExe, CLAUDE_HOOK_SETTINGS, {
              claudeVersion: version
            }),
            'claude-hook.cmd',
            plan,
            false
          )
        const execInstalled = reinstall({}, '2.1.139')

        expect(reinstall(execInstalled, claudeVersion)).toEqual(execInstalled)
        expect(reinstall({}, claudeVersion).hooks?.Stop?.[0]?.hooks?.[0]?.args).toBeUndefined()
      }
    )
  })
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
      expect(hooks).toEqual([
        userDefinition.hooks[0],
        expect.objectContaining({
          command: expect.stringMatching(/^export ORCA_HOOK_ASYNC=1; /),
          async: true,
          timeout: 10
        })
      ])
      expect(removeManagedHooks(installed, scriptFileName).config.hooks).toEqual({
        PermissionRequest: [userDefinition]
      })
    }
  )
})
