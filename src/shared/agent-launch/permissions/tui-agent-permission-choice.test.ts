import { describe, expect, it } from 'vitest'
import { agentArgsSetPermission, agentPermissionArgsForLaunch } from './agent-permission-args'
import { agentPermissionArgs, agentPermissionChoices } from './tui-agent-permission-choice'
import { resolveTuiAgentLaunchArgs } from '../choices/tui-agent-launch-defaults'
import { liftAgentPermissionArgs } from './tui-agent-permission-lift'

describe("Claude CLI Don't ask permission", () => {
  it('passes --permission-mode dontAsk for Claude and claude-agent-teams only', () => {
    expect(agentPermissionArgs('claude', 'dont-ask')).toBe('--permission-mode dontAsk')
    expect(agentPermissionArgs('claude-agent-teams', 'dont-ask')).toBe('--permission-mode dontAsk')
    for (const agent of [
      'codex',
      'antigravity',
      'qwen-code',
      'devin',
      'codebuddy',
      'cursor',
      'openclaude'
    ] as const) {
      expect(agentPermissionArgs(agent, 'dont-ask'), agent).toBe('')
      expect(agentPermissionChoices(agent).includes('dont-ask'), agent).toBe(false)
    }
    expect(agentPermissionChoices('claude').includes('dont-ask')).toBe(true)
    expect(agentPermissionChoices('claude-agent-teams').includes('dont-ask')).toBe(true)
  })

  it("builds Claude's terminal launch with --permission-mode dontAsk and never bypass", () => {
    const claude = resolveTuiAgentLaunchArgs('claude', { agentPermissionDefault: 'dont-ask' })
    expect(claude).toContain('--permission-mode dontAsk')
    expect(claude).not.toContain('dangerously')
    const codex = resolveTuiAgentLaunchArgs('codex', { agentPermissionDefault: 'dont-ask' })
    expect(codex).not.toContain('dontAsk')
    expect(codex).not.toContain('permission-mode')
  })

  it("lifts --permission-mode dontAsk into the Don't ask choice and lets user arguments win", () => {
    expect(liftAgentPermissionArgs('claude', '--permission-mode dontAsk')).toEqual({
      choice: 'dont-ask',
      args: ''
    })
    expect(agentArgsSetPermission('claude', '--permission-mode dontAsk')).toBe(true)
    expect(agentPermissionArgsForLaunch('claude', 'dont-ask', '')).toBe('--permission-mode dontAsk')
    expect(
      agentPermissionArgsForLaunch('claude', 'dont-ask', '--permission-mode acceptEdits')
    ).toBe(null)
  })
})
