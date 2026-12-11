import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentSessionLaunchPlan } from '@/lib/agent-session/launch/routing/agent-session-launch-plan'
import type { StructuredLaunchTerminal } from '@/lib/agent-session/launch/structured-agent-session-launch-admission'
import type { AgentTabLaunchOutcome } from './launch-agent-in-new-tab-host-agents'

type DeclinedHook = (target: unknown, activate?: false) => StructuredLaunchTerminal

const mocks = vi.hoisted((): { declined: { current: DeclinedHook | null } } => ({
  declined: { current: null }
}))

vi.mock('@/lib/agent-session/structured-agent-session-provisional-tab', () => ({
  beginStructuredAgentSessionProvisionalLaunch: (args: { onHostDeclined: DeclinedHook }) => {
    mocks.declined.current = args.onHostDeclined
    return { tab: null, settlement: new Promise(() => {}) }
  }
}))
vi.mock('@/lib/agent-session/launch/routing/agent-session-launch-plan', () => ({
  adoptAgentSessionLaunchVerdict: (verdict: unknown) => verdict
}))

const { launchStructuredAgentFromNewTab } =
  await import('./launch-agent-in-new-tab-structured-route')
const { reportedTerminalTab } = await import('./launch-agent-in-new-tab-host-agents')

const plan: Pick<AgentSessionLaunchPlan, 'requestId' | 'agent'> = {
  requestId: 'request-1',
  agent: 'claude'
}

describe('a structured launch whose host declines the chat', () => {
  beforeEach(() => {
    mocks.declined.current = null
  })

  it('settles with the tab the host created for its terminal fallback', async () => {
    const hostTerminal: AgentTabLaunchOutcome = {
      surface: { kind: 'host-published' },
      pasteDraftAfterLaunch: false,
      terminalCompletion: Promise.resolve({
        outcome: { status: 'created' },
        tabId: 'host-terminal-tab'
      })
    }
    launchStructuredAgentFromNewTab({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the route reads only the plan's request id and agent once the launch is mocked.
      plan: plan as AgentSessionLaunchPlan,
      worktreeId: 'repo::/work/app',
      openTerminal: () => hostTerminal
    })

    const terminal = mocks.declined.current?.({})
    expect(terminal).toBeDefined()
    await expect(reportedTerminalTab(terminal ?? { opened: false })).resolves.toEqual({
      tabId: 'host-terminal-tab'
    })
  })
})
