import { describe, expect, it, vi } from 'vitest'

vi.mock('../observations/structured-agent-session-read-work', () => ({
  readHostStructuredAgentSessionWork: async () => null
}))

const { StructuredAgentSessionIdleSweep } = await import('./structured-agent-session-idle-sweep')

function sweepWith(idleSince: number, now: number) {
  const child = { phase: 'ready' }
  const session = {
    child,
    journal: { reads: { input: async () => ({ submissions: [] }) } }
  }
  const sessions = Object.assign(new Map([['s1', session]]), {
    lastActivityAt: () => idleSince,
    touch: vi.fn()
  })
  const stopAgent = vi.fn(async () => {})
  const sweep = new StructuredAgentSessionIdleSweep({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the sweep reads only child, journal input and the activity clock.
    sessions: sessions as never,
    serialize: (_id, task) => task(),
    now: () => now,
    isDisposed: () => false,
    deliveryActive: () => false,
    childWorkOpen: () => false,
    hasOpenDispatch: () => false,
    providerHoldsDispatch: () => false,
    confirmIdle: async () => 'idle' as const,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the mocked work read never touches the store.
    store: {} as never,
    stopAgent,
    stopStartingAgent: vi.fn(async () => {}),
    startTimed: () => false,
    closeConversation: vi.fn(async () => true),
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: no warning is expected.
    logger: { warn: vi.fn() } as never,
    idleMs: () => 60_000
  })
  return { sweep, stopAgent }
}

describe('an idle chat agent Orca retires', () => {
  it('says the idle window retired it', async () => {
    const { sweep, stopAgent } = sweepWith(0, 120_000)
    await sweep.tick()
    expect(stopAgent).toHaveBeenCalledWith('s1', 'idle')
  })

  it('says an account switch retired it when that is why it was released', async () => {
    const { sweep, stopAgent } = sweepWith(0, 1)
    await sweep.release('s1', true, 'account-switch')
    expect(stopAgent).toHaveBeenCalledWith('s1', 'account-switch')
  })

  it('leaves an agent inside its window running', async () => {
    const { sweep, stopAgent } = sweepWith(100_000, 120_000)
    await sweep.tick()
    expect(stopAgent).not.toHaveBeenCalled()
  })
})
