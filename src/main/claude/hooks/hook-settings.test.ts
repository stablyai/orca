import { win32 } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type {
  HookCommandConfig,
  HooksConfig
} from '../../agent-hooks/installation/configuration/hook-config-schema'
import { claudeAcceptsExecFormHooks } from '../cli-capabilities/claude-hook-event-versions'
import { getManagedEventHook } from './claude-managed-event-hook'
import { getClaudeManagedHookPlan } from './claude-managed-hook-events'
import {
  applyManagedHooks,
  CLAUDE_HOOK_SETTINGS,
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

  it('replaces a plain-path entry when the Claude version changes its form', () => {
    const scriptPath = 'C:\\Users\\dev\\.orca\\agent-hooks\\claude-hook.cmd'
    const exePath = 'C:\\Users\\dev\\.orca\\agent-hooks\\orca-agent-hook.exe'
    const shellForm = {
      type: 'command',
      command: 'C:/Users/dev/.orca/agent-hooks/orca-agent-hook.exe claude',
      timeout: 10
    }
    const execForm = {
      type: 'command',
      command: exePath,
      args: ['claude', scriptPath],
      timeout: 10
    }
    let config: HooksConfig = {}
    for (const [version, expected] of [
      [null, shellForm],
      ['2.1.139', execForm],
      ['2.1.138', shellForm],
      ['2.1.139', execForm]
    ] as const) {
      const options = { execForm: claudeAcceptsExecFormHooks(version) }
      config = applyManagedHooks(
        config,
        (eventName) =>
          getManagedEventHook(eventName, scriptPath, CLAUDE_HOOK_SETTINGS, exePath, options),
        'claude-hook.cmd',
        plan,
        false
      )
      expect(config.hooks?.PostToolUse?.flatMap((definition) => definition.hooks)).toEqual([
        expected
      ])
    }
    expect(removeManagedHooks(config, 'claude-hook.cmd').config.hooks).toEqual({})
  })
})
