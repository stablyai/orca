import { win32 } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type {
  HookCommandConfig,
  HooksConfig
} from '../../agent-hooks/installation/configuration/hook-config-schema'
import { toCmdPathArgument } from '../../agent-hooks/installation/commands/windows-native-hook-guard-command'
import { claudeAcceptsExecFormHooks } from '../cli-capabilities/claude-hook-event-versions'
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

const isHooksConfig = (value: unknown): value is HooksConfig =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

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

  it.each([
    { profile: 'C:\\Users\\dev', direct: true },
    { profile: 'C:\\Users\\Jane Doe', direct: true },
    { profile: 'C:\\Users\\José 李', direct: true },
    { profile: 'C:\\Users\\50% off', direct: true },
    { profile: 'C:\\Users\\dev#1', direct: true },
    { profile: '\\\\server\\share\\dev', direct: true },
    { profile: 'C:\\Users\\Jane & Doe', direct: false },
    { profile: "C:\\Users\\O'Neil", direct: false },
    { profile: 'C:\\Users\\A #Team', direct: false },
    { profile: 'C:\\Users\\A @', direct: false }
  ])(
    'writes the safe Windows entry and migrates every older form: $profile',
    ({ profile, direct }) => {
      const agentHooks = win32.join(profile, '.orca', 'agent-hooks')
      const scriptPath = win32.join(agentHooks, 'claude-hook.cmd')
      const exePath = win32.join(agentHooks, 'orca-agent-hook.exe')
      const directHook: HookCommandConfig = {
        type: 'command',
        command: exePath,
        args: ['claude', scriptPath],
        timeout: 10
      }
      const preExec = getManagedEventHook('PreToolUse', scriptPath, CLAUDE_HOOK_SETTINGS, exePath, {
        execForm: false
      })
      const expected = direct ? directHook : preExec
      const hookFor = (eventName: string): HookCommandConfig =>
        getManagedEventHook(eventName, scriptPath, CLAUDE_HOOK_SETTINGS, exePath, {
          execForm: true
        })

      expect(hookFor('PreToolUse')).toEqual(expected)
      if (!direct) {
        expect(expected.command).toMatch(/powershell\.exe -NoProfile -EncodedCommand /)
        expect(expected.args).toBeUndefined()
      }

      const guard = getManagedEventHook('PreToolUse', scriptPath, CLAUDE_HOOK_SETTINGS, exePath, {
        execForm: true,
        guarded: true
      })
      const paneGuardArg = toCmdPathArgument(exePath)
      const paneGuard: HookCommandConfig | null = paneGuardArg
        ? {
            type: 'command',
            command: 'C:\\Windows\\System32\\cmd.exe',
            args: [
              '/d',
              '/v:off',
              '/c',
              ...'(if not defined ORCA_PANE_KEY if not defined ORCA_AGENT_PANE (echo {}& exit 0)) & if exist'.split(
                ' '
              ),
              paneGuardArg,
              '(2>nul',
              paneGuardArg,
              'claude',
              ...'|| (echo {}& exit 0)) else (echo {}& exit 0)'.split(' ')
            ],
            timeout: 10
          }
        : null
      const noExe = getManagedEventHook('PreToolUse', scriptPath, CLAUDE_HOOK_SETTINGS, null, {
        execForm: true
      })
      const userHook: HookCommandConfig = {
        type: 'command',
        command: 'C:\\tools\\user-hook.cmd'
      }

      // Settings stays installed before and after repair, with .cmd at index 0.
      const formsFor = (eventName: string): HookCommandConfig[] =>
        getInstalledManagedEventHookForms(eventName, scriptPath, CLAUDE_HOOK_SETTINGS, exePath)
      for (const existing of [guard, expected]) {
        const status = findManagedEventHookForms(
          { hooks: { PreToolUse: [{ hooks: [existing] }] } },
          ['PreToolUse'],
          formsFor
        )
        expect(status.missing).toEqual([])
        if (direct || existing === guard) {
          expect(status.matchedForms[0]).toBeGreaterThan(0)
        } else {
          expect(status.matchedForms).toEqual([0])
        }
      }
      expect(
        findManagedEventHookForms(
          { hooks: { PreToolUse: [{ hooks: [noExe] }] } },
          ['PreToolUse'],
          formsFor
        ).matchedForms
      ).toEqual([0])

      const legacyCmd: HookCommandConfig = {
        type: 'command',
        command: `"${scriptPath}"`,
        timeout: 10
      }
      const olderForms = [
        guard,
        ...(paneGuard ? [paneGuard] : []),
        directHook,
        preExec,
        noExe,
        legacyCmd
      ]
      for (const older of olderForms) {
        const installed = applyManagedHooks(
          { hooks: { PreToolUse: [{ hooks: [userHook, older] }] } },
          hookFor,
          'claude-hook.cmd',
          plan,
          false
        )
        expect(installed.hooks?.PreToolUse).toEqual([
          { hooks: [userHook] },
          { matcher: '*', hooks: [expected] }
        ])
      }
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

describe('Claude UserPromptSubmit async across unknown version probes', () => {
  afterEach(() => hostPlatform && Object.defineProperty(process, 'platform', hostPlatform))

  it('keeps Orca async across unknown probes, clears it on an old version, and leaves fresh installs and user hooks alone', () => {
    const userHook: HookCommandConfig = {
      type: 'command',
      command: '/home/dev/bin/prompt-log.sh',
      async: true
    }
    const userDef = { hooks: [userHook] }
    const targets = [
      {
        platform: 'linux' as const,
        scriptFileName: 'claude-hook.sh',
        posixCommands: true,
        hookFor: (eventName: string) =>
          getManagedEventHook(eventName, '/home/dev/.orca/agent-hooks/claude-hook.sh')
      },
      {
        platform: 'linux' as const,
        scriptFileName: 'claude-hook.sh',
        posixCommands: true,
        hookFor: (eventName: string) =>
          getPosixManagedEventHook(eventName, '/home/dev/.orca/agent-hooks/claude-hook.sh')
      },
      ...['C:\\Users\\dev', 'C:\\Users\\Jane Doe', 'C:\\Users\\Jane %20 Doe'].flatMap((profile) =>
        [true, false].map((hasExe) => {
          const agentHooks = win32.join(profile, '.orca', 'agent-hooks')
          const scriptPath = win32.join(agentHooks, 'claude-hook.cmd')
          const exePath = hasExe ? win32.join(agentHooks, 'orca-agent-hook.exe') : null
          return {
            platform: 'win32' as const,
            scriptFileName: 'claude-hook.cmd',
            posixCommands: false,
            hookFor: (eventName: string, version?: string) =>
              getManagedEventHook(eventName, scriptPath, CLAUDE_HOOK_SETTINGS, exePath, {
                execForm: claudeAcceptsExecFormHooks(version)
              })
          }
        })
      )
    ]

    for (const target of targets) {
      Object.defineProperty(process, 'platform', { value: target.platform })
      const merge = (config: HooksConfig, version?: string): HooksConfig =>
        applyManagedHooks(
          config,
          (eventName) => target.hookFor(eventName, version),
          target.scriptFileName,
          getClaudeManagedHookPlan(version),
          target.posixCommands
        )
      const promptHooks = (config: HooksConfig): HookCommandConfig[] =>
        config.hooks?.UserPromptSubmit?.flatMap((definition) => definition.hooks ?? []) ?? []

      const freshUnknown = merge({ hooks: { UserPromptSubmit: [userDef] } })
      expect(promptHooks(freshUnknown)).toEqual([userHook, target.hookFor('UserPromptSubmit')])
      expect(promptHooks(freshUnknown)[1]?.async).toBeUndefined()

      const capable = merge(freshUnknown, '2.1.280')
      expect(promptHooks(capable)).toEqual([
        userHook,
        { ...target.hookFor('UserPromptSubmit', '2.1.280'), async: true }
      ])

      const afterUnknown = merge(capable)
      expect(promptHooks(afterUnknown)).toEqual([
        userHook,
        { ...target.hookFor('UserPromptSubmit'), async: true }
      ])
      expect(afterUnknown.hooks?.PermissionRequest).toEqual(capable.hooks?.PermissionRequest)

      const downgraded = merge(afterUnknown, '2.1.279')
      expect(promptHooks(downgraded)).toEqual([
        userHook,
        target.hookFor('UserPromptSubmit', '2.1.279')
      ])
      expect(promptHooks(downgraded)[1]?.async).toBeUndefined()

      const explicitFalse = merge({
        hooks: {
          UserPromptSubmit: [
            userDef,
            { hooks: [{ ...target.hookFor('UserPromptSubmit', '2.1.280'), async: false }] }
          ]
        }
      })
      expect(promptHooks(explicitFalse)).toEqual([
        userHook,
        { ...target.hookFor('UserPromptSubmit'), async: false }
      ])

      const malformedInput: unknown = {
        hooks: {
          UserPromptSubmit: [
            null,
            { hooks: [null, { ...target.hookFor('UserPromptSubmit', '2.1.280'), async: true }] }
          ]
        }
      }
      if (!isHooksConfig(malformedInput)) {
        throw new Error('Expected malformed hooks config')
      }
      const besideMalformed = merge(malformedInput)
      expect(besideMalformed.hooks?.UserPromptSubmit).toEqual([
        null,
        { hooks: [null] },
        { hooks: [{ ...target.hookFor('UserPromptSubmit'), async: true }] }
      ])
    }
  })
})
