import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentLaunchRoute } from '@/lib/agent-session/launch/routing/agent-launch-routing'
import type { LaunchAgentInNewTabArgs } from '@/lib/agent-session/launch/new-tab/launch-agent-in-new-tab-args'

const { launchAgentInNewTabWithOutcome } = vi.hoisted(() => ({
  launchAgentInNewTabWithOutcome: vi.fn()
}))

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() } }))
vi.mock('@/store/index', () => ({
  useAppStore: {
    getState: () => ({ settings: {}, getKnownWorktreeById: () => undefined })
  }
}))
vi.mock('@/lib/agent-session/launch/inventory/agent-detection-target-inventory', () => ({
  ensureDetectedAgentsForWorktree: vi.fn()
}))
vi.mock('../inventory/host-chat-program-acquisition', () => ({
  AgentLaunchChoiceCancelled: class extends Error {},
  acquireAgentLaunchChoices: vi.fn(async () => ({
    detected: ['claude', 'codex'],
    offered: ['claude', 'codex']
  }))
}))
vi.mock('@/lib/workspace/ownership/resolved-worktree-execution-host', () => ({
  getResolvedExecutionHostIdForWorktree: () => null
}))
vi.mock('@/lib/agent-session/launch/new-tab/launch-agent-in-new-tab', () => ({
  launchAgentInNewTabWithOutcome
}))

import { launchAgentSessionContinuation } from './launch-agent-session-continuation'

async function launchClaudeHandoff(route: AgentLaunchRoute): Promise<LaunchAgentInNewTabArgs> {
  launchAgentInNewTabWithOutcome.mockReturnValue({
    surface: { kind: 'local-chat', tabId: 'tab-1' },
    pasteDraftAfterLaunch: false
  })
  await expect(
    launchAgentSessionContinuation({
      agent: 'claude',
      prompt: 'Continue the previous session.',
      worktreeId: 'wt-1',
      launchChoice: { agent: 'claude', route },
      launchSource: 'sidebar'
    })
  ).resolves.toBe(true)
  expect(launchAgentInNewTabWithOutcome).toHaveBeenCalledTimes(1)
  return launchAgentInNewTabWithOutcome.mock.calls[0][0]
}

describe('launchAgentSessionContinuation prompt delivery', () => {
  beforeEach(() => {
    launchAgentInNewTabWithOutcome.mockReset()
  })

  it('submits a Claude native chat but keeps a draft for its declined-chat terminal fallback', async () => {
    const args = await launchClaudeHandoff('structured-native-chat')

    expect(args.agentSessionLaunchPlan?.route).toBe('structured-native-chat')
    expect(args.agentSessionLaunchPlan?.promptDelivery).toBe('submit-after-ready')
    expect(args.promptDelivery).toBe('draft')
  })

  it('leaves a Claude handoff planned as a terminal as a draft', async () => {
    const args = await launchClaudeHandoff('terminal-tui')

    expect(args.agentSessionLaunchPlan?.route).toBe('terminal-tui')
    expect(args.agentSessionLaunchPlan?.promptDelivery).toBe('draft')
    expect(args.promptDelivery).toBe('draft')
  })
})
