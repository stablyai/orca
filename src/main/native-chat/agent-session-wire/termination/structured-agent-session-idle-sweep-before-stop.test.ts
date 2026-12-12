import { describe, expect, it, vi } from 'vitest'
import {
  StructuredAgentSessionIdleSweep,
  type StructuredAgentSessionIdleSweepDeps
} from './structured-agent-session-idle-sweep'

const SESSION = 'session-1'
const NOW = 10 * 60 * 60_000

function setup(beforeIdleStop?: StructuredAgentSessionIdleSweepDeps['beforeIdleStop']) {
  const order: string[] = []
  const child = { phase: 'running', fence: 1 }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the sweep reads only these session fields.
  const session = {
    child,
    journal: {
      readWork: async () => ({ activeTurn: false, actionablePrompt: false }),
      reads: { input: async () => ({ submissions: [] }) }
    }
  } as unknown as NonNullable<ReturnType<StructuredAgentSessionIdleSweepDeps['sessions']['get']>>
  const sessions = Object.assign(new Map([[SESSION, session]]), {
    lastActivityAt: () => 0,
    touch: () => {}
  })
  const stopAgent = vi.fn(async () => {
    order.push('stop')
  })
  const sweep = new StructuredAgentSessionIdleSweep({
    sessions,
    serialize: async (_id, task) => task(),
    now: () => NOW,
    isDisposed: () => false,
    deliveryActive: () => false,
    childWorkOpen: () => false,
    hasOpenDispatch: () => false,
    providerHoldsDispatch: () => false,
    confirmIdle: () => undefined,
    ...(beforeIdleStop
      ? {
          beforeIdleStop: (id: string) => {
            order.push('before')
            return beforeIdleStop(id)
          }
        }
      : {}),
    store: { getConversation: () => null, replacedRuntime: () => undefined },
    stopAgent,
    stopStartingAgent: async () => {},
    startTimed: () => false,
    closeConversation: async () => false,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only warn is called.
    logger: { warn: vi.fn() } as unknown as StructuredAgentSessionIdleSweepDeps['logger'],
    idleMs: () => 30 * 60_000
  })
  return { sweep, stopAgent, order }
}

describe('idle sweep work before an idle stop', () => {
  it("waits for the provider's last work before stopping an idle child", async () => {
    let finish: () => void = () => {}
    const { sweep, stopAgent, order } = setup(
      () => new Promise<void>((resolve) => (finish = resolve))
    )
    const ticking = sweep.tick()
    await vi.waitFor(() => expect(order).toEqual(['before']))
    expect(stopAgent).not.toHaveBeenCalled()

    finish()
    await ticking
    expect(order).toEqual(['before', 'stop'])
  })
})
