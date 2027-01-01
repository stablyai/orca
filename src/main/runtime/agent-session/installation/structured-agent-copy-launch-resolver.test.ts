import { describe, expect, it } from 'vitest'
import {
  agentCopySettingsRuntime,
  resolveStructuredAgentCopyLaunch
} from './structured-agent-copy-launch-resolver'

describe('agentCopySettingsRuntime', () => {
  const settings = {
    agentCmdOverrides: { pi: '/usr/bin/pi-old' },
    agentCopies: [{ id: 'pi.current', name: 'Current', agent: 'pi' as const, command: '/opt/pi' }]
  }
  const runtime = { requireStore: () => ({ getSettings: () => settings }) }

  it("reads a copy launch's checks from the copy's own command", () => {
    const copied = agentCopySettingsRuntime(runtime, 'pi.current').requireStore().getSettings()
    expect(copied.agentCmdOverrides?.pi).toBe('/opt/pi')
  })

  it('keeps the base command for a launch without a copy', () => {
    expect(agentCopySettingsRuntime(runtime, undefined)).toBe(runtime)
  })
})

it('resolves a turned-off copy for a chat already running as that copy', () => {
  const settings = {
    agentCopies: [
      {
        id: 'claude.off',
        name: 'Off',
        agent: 'claude' as const,
        disabled: true as const,
        args: '--model haiku',
        command: 'my-claude'
      }
    ]
  }
  const launch = resolveStructuredAgentCopyLaunch(
    {
      requireStore: () => ({ getSettings: () => settings }),
      structuredAgentLaunchEnv: () => ({})
    },
    'claude',
    'claude.off'
  )
  expect(launch?.launchArgs).toEqual(['--model', 'haiku'])
  expect(launch?.commandSettings.agentCmdOverrides?.claude).toBe('my-claude')
})

it('does not launch a chat with Claude login files in the project', () => {
  const settings = {
    agentCopies: [
      {
        id: 'claude.work',
        name: 'Work',
        agent: 'claude' as const,
        env: { CLAUDE_CONFIG_DIR: './login', OTHER: 'kept' }
      }
    ]
  }
  const launch = resolveStructuredAgentCopyLaunch(
    {
      requireStore: () => ({ getSettings: () => settings }),
      structuredAgentLaunchEnv: () => ({})
    },
    'claude',
    'claude.work'
  )
  expect(launch?.commandSettings.agentDefaultEnv?.claude).toEqual({ OTHER: 'kept' })
})
