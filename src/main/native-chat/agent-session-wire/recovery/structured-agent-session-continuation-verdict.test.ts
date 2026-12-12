import { describe, expect, it, vi } from 'vitest'
import { recordingStructuredAgentSessionLogger } from '../host/testing/structured-agent-session-logger.test-fixture'
import { noteContinuationOutcome } from './structured-agent-session-continuation-verdict'
import type { StructuredAgentSessionContinuationOutcome } from './structured-agent-session-restart-continuation'

// Only a continuation the agent took may release what the restart held; any other outcome leaves
// the person's queued messages waiting for them.
function deps() {
  return {
    note: vi.fn(async () => undefined),
    logger: recordingStructuredAgentSessionLogger().logger,
    liftRestartHold: vi.fn(async () => undefined)
  }
}

describe('noteContinuationOutcome', () => {
  it('releases the restart hold when the continuation was taken', async () => {
    const d = deps()
    await noteContinuationOutcome(d, 'chat-1', {
      sessionId: 'chat-1',
      outcome: 'continued'
    })
    expect(d.liftRestartHold).toHaveBeenCalledWith('chat-1')
  })

  it.each<StructuredAgentSessionContinuationOutcome>([
    { sessionId: 'chat-1', outcome: 'refused', reason: 'agent_session_dispatch_rejected' },
    { sessionId: 'chat-1', outcome: 'unknown' },
    { sessionId: 'chat-1', outcome: 'pending' }
  ])('keeps the hold when the continuation was $outcome', async (result) => {
    const d = deps()
    await noteContinuationOutcome(d, 'chat-1', result)
    expect(d.liftRestartHold).not.toHaveBeenCalled()
    expect(d.note).toHaveBeenCalled()
  })
})
