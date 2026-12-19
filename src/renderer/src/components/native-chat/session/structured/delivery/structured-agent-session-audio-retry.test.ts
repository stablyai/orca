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
import {
  noteStructuredAgentSessionFence,
  resetStructuredAgentSessionFencesForTests
} from './structured-agent-session-send-attempt'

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

  it('orders a recovered retry between an in-flight message and the next send', async () => {
    const calls = deferredCalls()
    const recording = sendStructuredAgentSessionMessage({
      sessionId: SESSION,
      target,
      text: '',
      audioDataUrl: 'data:audio/wav;base64,AAAA',
      audioAdmitted: () => true
    })!
    await flush()
    await vi.advanceTimersByTimeAsync(STRUCTURED_AGENT_SESSION_SEND_BUDGET_MS)
    expect(await recording.outcome).toBe('unconfirmed')
    const before = sendStructuredAgentSessionMessage({
      sessionId: SESSION,
      target,
      text: 'before'
    })!
    await flush()
    calls[0].resolve(refusedSend)
    await flush()
    retryStructuredAgentSessionPendingSend(recording.clientMessageId)
    await flush()
    expect(calls).toHaveLength(2)
    calls[1].resolve(okSubmission(before.clientMessageId, 'accepted'))
    await expect(before.outcome).resolves.toBe('recorded')
    await vi.advanceTimersByTimeAsync(0)
    expect(calls).toHaveLength(3)
    const after = sendStructuredAgentSessionMessage({ sessionId: SESSION, target, text: 'after' })!
    await flush()
    expect(calls).toHaveLength(3)
    calls[2].resolve(okSubmission(recording.clientMessageId, 'accepted'))
    await vi.advanceTimersByTimeAsync(0)
    expect(calls).toHaveLength(4)
    calls[3].resolve(okSubmission(after.clientMessageId, 'accepted'))
    await expect(after.outcome).resolves.toBe('recorded')
    expect(phases()).toEqual([])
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

  it('sends audio with the live selection checked at attempt time instead of stale captured options', async () => {
    resetStructuredAgentSessionFencesForTests()
    const calls = deferredCalls()
    let liveModel = 'text-only'
    let admitted = false
    const sent = sendStructuredAgentSessionMessage({
      sessionId: SESSION,
      target,
      text: '',
      audioDataUrl: 'data:audio/wav;base64,AAAA',
      options: { model: 'text-only' },
      selection: { model: 'text-only' },
      optionsAgent: 'claude',
      audioAdmitted: () => admitted,
      audioSelection: () => ({
        options: { model: liveModel },
        selection: { model: liveModel },
        optionsAgent: 'codex'
      })
    })!
    await flush()
    expect(mocks.call.mock.calls[0]?.[1]).toBe('agentSession.history')
    liveModel = 'audio-live'
    admitted = true
    calls[0].resolve({ ok: true, page: { fence: 4 } })
    await flush()
    const sendCall = mocks.call.mock.calls.find((call) => call[1] === 'agentSession.send')
    expect(sendCall?.[2]).toMatchObject({
      options: { model: 'audio-live' },
      selection: { model: 'audio-live' },
      optionsAgent: 'codex'
    })
    calls[1].resolve(okSubmission(sent.clientMessageId, 'accepted'))
    await expect(sent.outcome).resolves.toBe('recorded')
  })
})
