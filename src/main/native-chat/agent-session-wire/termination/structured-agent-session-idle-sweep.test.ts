import { describe, expect, it, vi } from 'vitest'
import type { StructuredAgentSessionHostSession } from '../host/structured-agent-session-host-types'
import {
  STRUCTURED_AGENT_SESSION_IDLE_MS,
  StructuredAgentSessionIdleSweep
} from './structured-agent-session-idle-sweep'

const SESSION_ID = 'ses_background_only'
const NOW = 1_000_000_000

/** A ready chat whose journal reports no turn and no prompt work. */
function sessionStub(): StructuredAgentSessionHostSession {
  return {
    params: {},
    child: { phase: 'ready', fence: 1, generation: null },
    journal: {
      reads: { input: async () => ({ submissions: [] }) },
      readWork: async () => ({ activeTurn: false, actionablePrompt: false })
    }
  } as unknown as StructuredAgentSessionHostSession
}

describe('StructuredAgentSessionIdleSweep', () => {
  it('settles stale provider background work when no child handle is open', async () => {
    const reconcileStaleChildWork = vi.fn(() => true)
    const drainProviderEvidence = vi.fn(async () => 'drained')
    const sessions = Object.assign(new Map([[SESSION_ID, sessionStub()]]), {
      lastActivityAt: () => NOW - STRUCTURED_AGENT_SESSION_IDLE_MS - 1,
      touch: () => {}
    })
    const sweep = new StructuredAgentSessionIdleSweep({
      sessions,
      serialize: async (_sessionId, task) => task(),
      now: () => NOW,
      isDisposed: () => false,
      deliveryActive: () => false,
      childWorkOpen: () => false,
      hasOpenDispatch: () => false,
      providerHoldsDispatch: () => false,
      confirmIdle: () => 'unknown',
      reconcileStaleChildWork,
      drainProviderEvidence,
      store: { getConversation: () => null, replacedRuntime: () => undefined },
      stopAgent: async () => {},
      stopStartingAgent: async () => {},
      startTimed: () => false,
      closeConversation: async () => false,
      logger: { warn: () => {} },
      intervalMs: 1
    } as never)

    await sweep.tick()

    expect(reconcileStaleChildWork).toHaveBeenCalledTimes(1)
    expect(drainProviderEvidence).toHaveBeenCalledTimes(1)
  })
})
