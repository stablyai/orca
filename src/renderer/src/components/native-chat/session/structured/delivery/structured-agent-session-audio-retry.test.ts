import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  mocks,
  SESSION,
  target,
  deferredCalls,
  okSubmission,
  refusedSend,
  flush,
  phases
} from './structured-agent-session-message-sender.test-fixture'
import { STRUCTURED_AGENT_SESSION_SEND_BUDGET_MS } from './structured-agent-session-send-runtime'
import {
  retryStructuredAgentSessionPendingSend,
  resetStructuredAgentSessionSendsForTests,
  sendStructuredAgentSessionMessage
} from './structured-agent-session-message-sender'
import {
  getStructuredAgentSessionPendingSends,
  attachAudioReaders
} from './structured-agent-session-pending-sends'
import { noteStructuredAgentSessionFence } from './structured-agent-session-send-attempt'

describe('native recording retry', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    mocks.call.mockReset()
    mocks.handBack.mockClear()
    mocks.compatible.mockReset()
    mocks.compatible.mockResolvedValue(undefined)
    noteStructuredAgentSessionFence(SESSION, 4)
  })
  afterEach(() => {
    resetStructuredAgentSessionSendsForTests()
    vi.useRealTimers()
  })

  it('keeps late refusals retryable with the reopened chat model and blocks intervening text', async () => {
    const calls = deferredCalls()
    let supported = true
    const sent = sendStructuredAgentSessionMessage({
      sessionId: SESSION,
      target,
      text: '',
      audioDataUrl: 'data:audio/wav;base64,AAAA',
      audioAdmitted: () => supported
    })!
    await flush()
    await vi.advanceTimersByTimeAsync(STRUCTURED_AGENT_SESSION_SEND_BUDGET_MS)
    expect(await sent.outcome).toBe('unconfirmed')
    retryStructuredAgentSessionPendingSend(sent.clientMessageId)
    expect(calls).toHaveLength(1)
    supported = false
    calls[0].resolve(refusedSend)
    await flush()
    expect(getStructuredAgentSessionPendingSends(SESSION)[0]?.uploadState).toBe('failed')
    expect(
      sendStructuredAgentSessionMessage({ sessionId: SESSION, target, text: 'next' })
    ).toBeNull()
    const detach = attachAudioReaders(SESSION, {
      audioAdmitted: () => true,
      audioSelection: () => ({ selection: { model: 'reopened' } })
    })
    retryStructuredAgentSessionPendingSend(sent.clientMessageId)
    await flush()
    expect(calls).toHaveLength(2)
    expect(getStructuredAgentSessionPendingSends(SESSION)[0]?.selection).toEqual({
      model: 'reopened'
    })
    calls[1].resolve(okSubmission(sent.clientMessageId, 'accepted'))
    await flush()
    detach()
    expect(mocks.handBack).not.toHaveBeenCalled()
    expect(phases()).toEqual([])
  })
})
