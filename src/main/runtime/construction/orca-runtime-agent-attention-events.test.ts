// Every build's runtime publishes terminalAgentAttention, including the shipped one, where the
// sidebar-inputs switch is off and its runtime layers are not in the class chain (#70636).
import { describe, expect, it, vi } from 'vitest'
import type { AgentPaneChange } from '../../agent-hooks/observations/agent-transition-detector'
import type { RuntimeClientEvent } from '../../../shared/remote-runtime/session-graph/runtime-client-events'
import { ORCA_SIDEBAR_INPUTS_IS_MAIN } from '../../../shared/sidebar-list/feed/sidebar-inputs-switch'
import type * as AttentionEvents from '../client/events/terminal-agent-attention-events'

const published = vi.hoisted(() => {
  const listeners: ((change: AgentPaneChange) => void)[] = []
  return { listeners }
})
vi.mock('../client/events/terminal-agent-attention-events', async (actual) => {
  const real = await actual<typeof AttentionEvents>()
  return {
    ...real,
    publishTerminalAgentAttention: vi.fn(
      (
        transitions: Parameters<typeof real.publishTerminalAgentAttention>[0],
        emit: Parameters<typeof real.publishTerminalAgentAttention>[1]
      ) =>
        real.publishTerminalAgentAttention(
          {
            subscribeHostLists: (listener) => {
              published.listeners.push(listener)
              return transitions.subscribeHostLists(listener)
            }
          },
          emit
        )
    )
  }
})

const { OrcaRuntimeService } = await import('../orca-runtime')
const { partialRuntimeStore } = await import('./test-context/runtime-store-partial-fixture')

const workspace = { worktreeId: 'repo::/work/wt', sshHostId: null }
const moved = (to: 'done' | 'needs-you' | 'working'): AgentPaneChange => ({
  kind: 'moved',
  paneKey: 'tab-1:1',
  workspace,
  from: to === 'working' ? 'done' : 'working',
  to,
  at: 1,
  transition: null
})

describe('agent attention events in a shipped-build runtime', () => {
  it('subscribes once and emits for a finish and a need for input', () => {
    expect(ORCA_SIDEBAR_INPUTS_IS_MAIN).toBe(false)
    const runtime = new OrcaRuntimeService(partialRuntimeStore())
    expect(published.listeners).toHaveLength(1)

    const events: RuntimeClientEvent[] = []
    runtime.onClientEvent((event) => {
      if (event.type === 'terminalAgentAttention') {
        events.push(event)
      }
    })
    published.listeners[0]!(moved('done'))
    published.listeners[0]!(moved('needs-you'))
    published.listeners[0]!(moved('working'))
    expect(events).toEqual([
      { type: 'terminalAgentAttention', worktreeId: 'repo::/work/wt' },
      { type: 'terminalAgentAttention', worktreeId: 'repo::/work/wt' }
    ])
  })
})
