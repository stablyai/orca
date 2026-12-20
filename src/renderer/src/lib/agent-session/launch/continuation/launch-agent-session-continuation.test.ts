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
  // The real acquisition offers a chat-only agent only when it is the preferred chat agent
  // (a terminal default offers no chat for DSH); mirror that eligibility at this seam.
  acquireAgentLaunchChoices: vi.fn(async (...args: unknown[]) => ({
    detected: ['claude', 'codex'],
    offered: ['claude', 'codex', ...(args[5] === 'dsh' ? ['dsh'] : [])]
  }))
}))
vi.mock('@/lib/workspace/ownership/resolved-worktree-execution-host', () => ({
  getResolvedExecutionHostIdForWorktree: () => null
}))
vi.mock('@/lib/agent-session/launch/new-tab/launch-agent-in-new-tab', () => ({
  launchAgentInNewTabWithOutcome
}))

import { launchAgentSessionContinuation } from './launch-agent-session-continuation'
import { acquireAgentLaunchChoices } from '../inventory/host-chat-program-acquisition'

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
    vi.mocked(acquireAgentLaunchChoices).mockClear()
  })

  it('submits a Claude native chat but keeps a draft for its declined-chat terminal fallback', async () => {
    const args = await launchClaudeHandoff('structured-native-chat')

    expect(args.agentSessionLaunchPlan?.route).toBe('structured-native-chat')
    expect(args.agentSessionLaunchPlan?.promptDelivery).toBe('submit-after-ready')
    expect(args.promptDelivery).toBe('draft')
    // Claude's CLI is detected, so a host decline may still fall back to its terminal.
    expect(args.agentSessionLaunchPlan?.requestedSurface).toBeUndefined()
    expect(args.agentSessionLaunchPlan?.declinedFallbackRequiresDetectedCli).toBeUndefined()
  })

  it('leaves a Claude handoff planned as a terminal as a draft', async () => {
    const args = await launchClaudeHandoff('terminal-tui')

    expect(args.agentSessionLaunchPlan?.route).toBe('terminal-tui')
    expect(args.agentSessionLaunchPlan?.promptDelivery).toBe('draft')
    expect(args.promptDelivery).toBe('draft')
  })

  it('admits a selected DSH chat under the terminal default by carrying the chat preference into admission', async () => {
    launchAgentInNewTabWithOutcome.mockReturnValue({
      surface: { kind: 'local-chat', tabId: 'tab-1' },
      pasteDraftAfterLaunch: false
    })
    await expect(
      launchAgentSessionContinuation({
        agent: 'dsh',
        prompt: 'Continue the previous session.',
        worktreeId: 'wt-1',
        launchChoice: { agent: 'dsh', route: 'structured-native-chat' },
        launchSource: 'sidebar'
      })
    ).resolves.toBe(true)
    expect(vi.mocked(acquireAgentLaunchChoices).mock.calls[0][5]).toBe('dsh')
    expect(launchAgentInNewTabWithOutcome.mock.calls[0][0].agentSessionLaunchPlan?.route).toBe(
      'structured-native-chat'
    )
    // No detected DSH CLI: the decline gate may fall back only once a CLI is confirmed detected.
    expect(
      launchAgentInNewTabWithOutcome.mock.calls[0][0].agentSessionLaunchPlan?.requestedSurface
    ).toBeUndefined()
    expect(
      launchAgentInNewTabWithOutcome.mock.calls[0][0].agentSessionLaunchPlan
        ?.declinedFallbackRequiresDetectedCli
    ).toBe(true)
  })

  it('marks the plan for a confirmed-CLI decline gate when CLI detection is still pending', async () => {
    vi.mocked(acquireAgentLaunchChoices).mockResolvedValueOnce({
      detected: null,
      offered: ['dsh']
    })
    launchAgentInNewTabWithOutcome.mockReturnValue({
      surface: { kind: 'local-chat', tabId: 'tab-1' },
      pasteDraftAfterLaunch: false
    })
    await expect(
      launchAgentSessionContinuation({
        agent: 'dsh',
        prompt: 'Continue the previous session.',
        worktreeId: 'wt-1',
        launchChoice: { agent: 'dsh', route: 'structured-native-chat' },
        launchSource: 'sidebar'
      })
    ).resolves.toBe(true)
    // The decline gate itself is covered in structured-agent-session-launch-admission.test.ts.
    expect(
      launchAgentInNewTabWithOutcome.mock.calls[0][0].agentSessionLaunchPlan?.requestedSurface
    ).toBeUndefined()
    expect(
      launchAgentInNewTabWithOutcome.mock.calls[0][0].agentSessionLaunchPlan
        ?.declinedFallbackRequiresDetectedCli
    ).toBe(true)
  })

  it('keeps detected-CLI validation for a terminal DSH handoff', async () => {
    await expect(
      launchAgentSessionContinuation({
        agent: 'dsh',
        prompt: 'Continue the previous session.',
        worktreeId: 'wt-1',
        launchChoice: { agent: 'dsh', route: 'terminal-tui' },
        launchSource: 'sidebar'
      })
    ).resolves.toBe(false)
    expect(vi.mocked(acquireAgentLaunchChoices).mock.calls[0][5]).toBeUndefined()
    expect(launchAgentInNewTabWithOutcome).not.toHaveBeenCalled()
  })
})
