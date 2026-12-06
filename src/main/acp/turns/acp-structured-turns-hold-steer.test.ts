import { describe, expect, it, vi } from 'vitest'
import { createStructuredAgentSessionLogger } from '../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import { GENERIC_ACP_DIALECT } from '../acp-dialects/acp-dialect'
import { AcpStructuredLane } from '../journal/acp-structured-lane'
import { AcpStructuredTurns } from './acp-structured-turns'

function createTurnsHarness() {
  const promptReply = Promise.withResolvers<{ stopReason: 'end_turn' }>()
  const prompt = vi.fn(() => promptReply.promise)
  const cancel = vi.fn(async () => {})
  const requestExtension = vi.fn(async () => ({}))
  const settle = vi.fn()
  const lane = new AcpStructuredLane({
    sink: { tryAppendTransition: () => ({ accepted: true }) },
    sessionId: 'chat',
    providerSessionId: 'provider-session',
    agent: 'test-agent',
    agentName: 'Test Agent',
    generation: 'gen-1',
    dialect: GENERIC_ACP_DIALECT,
    logger: createStructuredAgentSessionLogger(),
    onInputAccepted: (id) => turns.accept(id),
    onFailed: (reason) => {
      throw new Error(reason)
    }
  })
  const turns = new AcpStructuredTurns({
    connection: { prompt, cancel, requestExtension },
    lane,
    withdrawRequests: () => {},
    withdrawPromptRequests: () => {},
    agentName: 'Test Agent',
    compactCommand: '/compact',
    now: () => 1_000,
    settle,
    sessionLost: (error) => {
      throw error
    }
  })
  return { turns, lane, prompt, promptReply }
}

describe('AcpStructuredTurns holdSteer prompt-slot ownership', () => {
  it('queues dispatch() while holdSteer() is active and starts it on release()', async () => {
    const { turns, lane, prompt, promptReply } = createTurnsHarness()
    try {
      const release = turns.holdSteer()
      turns.dispatch(
        { clientMessageId: 'msg-1', requestedAt: 1, prompt: [{ type: 'text', text: 'Hello' }] },
        'cancel'
      )

      expect(prompt).not.toHaveBeenCalled()
      expect(turns.holdsSteers).toBe(true)

      release()
      expect(prompt).toHaveBeenCalledTimes(1)
    } finally {
      promptReply.resolve({ stopReason: 'end_turn' })
      await promptReply.promise
      lane.dispose()
    }
  })

  it('refuses compact() while holdSteer() owns the prompt slot', async () => {
    const { turns, lane, prompt, promptReply } = createTurnsHarness()
    const release = turns.holdSteer()
    try {
      await expect(
        turns.compact({
          clientMessageId: 'cmp-1',
          turnId: 'turn-compact',
          identity: { provider: 'orca', clientMessageId: 'cmp-1' },
          resultIdentity: { provider: 'orca', clientMessageId: 'cmp-1:result' },
          running: { kind: 'turn', turnId: 'turn-compact', state: 'running' }
        })
      ).rejects.toThrow(/still working/)
      expect(prompt).not.toHaveBeenCalled()
    } finally {
      release()
      promptReply.resolve({ stopReason: 'end_turn' })
      lane.dispose()
    }
  })

  it('keeps holdSteer() release idempotent so double-release cannot corrupt a later hold', async () => {
    const { turns, lane, prompt, promptReply } = createTurnsHarness()
    try {
      const firstRelease = turns.holdSteer()
      firstRelease()
      firstRelease()

      const secondRelease = turns.holdSteer()
      turns.dispatch(
        { clientMessageId: 'msg-2', requestedAt: 2, prompt: [{ type: 'text', text: 'Next' }] },
        'cancel'
      )
      expect(prompt).not.toHaveBeenCalled()

      secondRelease()
      expect(prompt).toHaveBeenCalledTimes(1)
    } finally {
      promptReply.resolve({ stopReason: 'end_turn' })
      await promptReply.promise
      lane.dispose()
    }
  })
})
