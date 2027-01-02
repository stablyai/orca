import { describe, expect, it } from 'vitest'
import { buildAgentResumeStartupPlan } from '../startup/tui-agent-resume-startup'
import { agentChatPermissionModes } from './agent-chat-permission-support'
import { agentPermissionArgsForLaunch } from './agent-permission-args'
import { liftAgentPermissionArgs } from './tui-agent-permission-lift'
import { applyAgentPermissionMode, AUTO_TUI_AGENT_ARGS } from './tui-agent-permissions'

describe('Grok Auto-review permissions', () => {
  it('maps terminal permission modes and leaves user-specified permission flags authoritative', () => {
    expect(AUTO_TUI_AGENT_ARGS.grok).toBe('--permission-mode auto')
    expect(agentPermissionArgsForLaunch('grok', 'auto', '')).toBe('--permission-mode auto')
    expect(agentPermissionArgsForLaunch('grok', 'ask', '')).toBe('--permission-mode default')
    expect(agentPermissionArgsForLaunch('grok', 'full-access', '')).toBe(
      '--permission-mode bypassPermissions'
    )
    expect(agentPermissionArgsForLaunch('grok', 'own', '')).toBe('')
    expect(agentPermissionArgsForLaunch('grok', 'auto', '--model grok-4.6 --continue')).toBe(
      '--permission-mode auto'
    )
    for (const userArgs of [
      '--permission-mode default',
      '--permission-mode=plan',
      '--always-approve',
      '--yolo',
      '--dangerously-skip-permissions'
    ]) {
      expect(agentPermissionArgsForLaunch('grok', 'auto', userArgs)).toBeNull()
    }
  })

  it('lifts --permission-mode auto and preserves it across terminal resume', () => {
    expect(liftAgentPermissionArgs('grok', '--model grok-4.6 --permission-mode auto')).toEqual({
      choice: 'auto',
      args: '--model grok-4.6'
    })
    const resumed = buildAgentResumeStartupPlan({
      agent: 'grok',
      providerSession: { key: 'session_id', id: 'grok-session-1' },
      cmdOverrides: {},
      platform: 'linux',
      agentArgs: '--permission-mode auto --model grok-4.6',
      agentCommand: "grok '--permission-mode' 'auto' '--model' 'grok-4.6'"
    })
    expect(resumed?.launchCommand).toContain('--permission-mode')
    expect(resumed?.launchCommand).toContain('auto')
    expect(resumed?.launchCommand).toContain('--resume')
    expect(resumed?.launchCommand).toContain('grok-session-1')
  })

  it('exposes Approve for me in Grok chats and global permission settings', () => {
    expect(agentChatPermissionModes('grok')?.modes).toEqual(['ask', 'auto', 'full-access'])
    expect(
      applyAgentPermissionMode({ mode: 'auto', agent: 'grok', agentDefaultArgs: {} })
        .agentDefaultArgs.grok
    ).toBe('--permission-mode auto')
  })
})
