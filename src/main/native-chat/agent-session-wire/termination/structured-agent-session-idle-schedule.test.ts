import { describe, expect, it, vi } from 'vitest'
import { StructuredAgentSessionIdleSweep } from './structured-agent-session-idle-sweep'

describe('StructuredAgentSessionIdleSweep schedules', () => {
  it('keeps a Claude agent alive for a schedule that is not yet due soon', async () => {
    const now = 10_000
    const waits = vi.fn((_sessionId: string, _now: number, anyTime?: boolean) => anyTime === true)
    const stopAgent = vi.fn()
    const sessions = new Map([
      [
        'session',
        {
          child: { phase: 'ready', fence: 1 },
          journal: {
            reads: { input: async () => ({ submissions: [] }) },
            readWork: async () => ({ activeTurn: false, actionablePrompt: false })
          }
        }
      ]
    ]) as unknown as ConstructorParameters<typeof StructuredAgentSessionIdleSweep>[0]['sessions']
    Object.assign(sessions, { lastActivityAt: () => 0, touch: vi.fn() })
    const sweep = new StructuredAgentSessionIdleSweep({
      sessions,
      serialize: async (_id, task) => task(),
      now: () => now,
      isDisposed: () => false,
      deliveryActive: () => false,
      childWorkOpen: () => false,
      hasOpenDispatch: () => false,
      providerHoldsDispatch: () => false,
      confirmIdle: async () => 'idle',
      awaitsSchedule: waits,
      drainProviderEvidence: async () => 'drained',
      stopAgent,
      stopStartingAgent: vi.fn(),
      startTimed: () => false,
      closeConversation: vi.fn(),
      store: {} as never,
      logger: { warn: vi.fn() }
    })
    const idle = sweep as unknown as {
      tickUnderSerialize(
        sessionId: string,
        idleMs: number | null,
        confirmed: null,
        releasing: boolean
      ): Promise<unknown>
    }
    await expect(idle.tickUnderSerialize('session', 0, null, false)).resolves.toBeNull()
    expect(waits).toHaveBeenCalledWith('session', now, true)
    expect(stopAgent).not.toHaveBeenCalled()
  })
})
