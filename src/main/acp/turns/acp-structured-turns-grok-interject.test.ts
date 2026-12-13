import { describe, expect, it, vi } from 'vitest'
import { createStructuredAgentSessionLogger } from '../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import type { AcpDialect } from '../acp-dialects/acp-dialect'
import { GROK_ACP_DIALECT } from '../acp-dialects/grok-dialect'
import { AcpStructuredLane } from '../journal/acp-structured-lane'
import { acpPromptTurnId } from '../timeline/acp-prompt-turns'
import { AcpStructuredTurns } from './acp-structured-turns'

const IMAGE = { type: 'image' as const, data: 'aGk=', mimeType: 'image/png' }

function grokChat(reply: () => Promise<unknown>, dialect: AcpDialect | null = GROK_ACP_DIALECT) {
  const lane = new AcpStructuredLane({
    sink: { tryAppendTransition: () => ({ accepted: true }) },
    sessionId: 'chat',
    providerSessionId: 'grok-session',
    agent: 'grok',
    agentName: 'Grok',
    generation: 'generation',
    dialect: GROK_ACP_DIALECT,
    logger: createStructuredAgentSessionLogger(),
    onInputAccepted: (id) => turns.accept(id),
    onFailed: expect.unreachable
  })
  const first = Promise.withResolvers<{ stopReason: 'end_turn' | 'cancelled' }>()
  const prompt = vi.fn((_prompt: unknown) =>
    prompt.mock.calls.length === 1 ? first.promise : new Promise<never>(() => {})
  )
  const cancel = vi.fn(async () => {})
  const requestExtension = vi.fn((_method: string, _params: unknown) => reply())
  const settle = vi.fn()
  // Mirrors the handshake: the session joins steering only when the dialect opts in.
  const steers = dialect?.sessionSteering?.({ protocolVersion: 1 }) === true
  const turns = new AcpStructuredTurns({
    connection: { prompt, cancel, requestExtension },
    lane,
    ...(dialect ? { dialect } : {}),
    ...(steers ? { steeringSessionId: 'grok-session' } : {}),
    withdrawRequests: () => {},
    withdrawPromptRequests: () => {},
    agentName: 'Grok',
    now: () => 3,
    settle,
    sessionLost: (error) => {
      throw error
    }
  })
  turns.dispatch(
    { clientMessageId: 'work', requestedAt: 1, prompt: [{ type: 'text', text: 'Run the tests' }] },
    'cancel'
  )
  // Grok opens a prompt's turn on its first update tagged with that prompt; steers join open turns.
  lane.apply(
    lane.translator.notification(
      'session/update',
      {
        sessionId: 'grok-session',
        _meta: { promptId: acpPromptTurnId('work') },
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'On it' } }
      },
      2
    )
  )
  const steer = () =>
    turns.dispatch(
      {
        clientMessageId: 'steer',
        requestedAt: 2,
        prompt: [{ type: 'text', text: 'Also check lint' }, IMAGE]
      },
      'steer'
    )
  const dispose = async () => {
    first.resolve({ stopReason: 'end_turn' })
    await first.promise
    lane.dispose()
  }
  return { lane, first, prompt, cancel, requestExtension, settle, steer, dispose }
}

describe('Grok steering via _x.ai/interject', () => {
  it('interjects a steer into the running prompt without cancelling it', async () => {
    const chat = grokChat(async () => ({ result: { status: 'queued' } }))
    try {
      chat.steer()
      await vi.waitFor(() =>
        expect(chat.settle).toHaveBeenCalledWith(
          expect.objectContaining({
            clientMessageId: 'steer',
            answeredInTurn: { via: 'steer', turn: chat.lane.promptTurnIdentity('work') }
          })
        )
      )
      expect(chat.requestExtension).toHaveBeenCalledExactlyOnceWith('_x.ai/interject', {
        sessionId: 'grok-session',
        text: 'Also check lint',
        content: [IMAGE]
      })
      expect(chat.cancel).not.toHaveBeenCalled()
      expect(chat.prompt).toHaveBeenCalledTimes(1)
    } finally {
      await chat.dispose()
    }
  })

  it('falls back to cancel and restart when Grok does not queue the interjection', async () => {
    const chat = grokChat(async () => ({ result: { status: 'rejected' } }))
    try {
      chat.steer()
      await vi.waitFor(() => expect(chat.cancel).toHaveBeenCalledTimes(1))
      expect(chat.requestExtension).toHaveBeenCalledTimes(1)
      chat.first.resolve({ stopReason: 'cancelled' })
      await vi.waitFor(() => expect(chat.prompt).toHaveBeenCalledTimes(2))
      expect(chat.prompt.mock.calls[1]![0]).toEqual([
        { type: 'text', text: 'Also check lint' },
        IMAGE
      ])
    } finally {
      await chat.dispose()
    }
  })

  it('keeps cancel and restart for a dialect without session steering', async () => {
    const chat = grokChat(async () => expect.unreachable(), null)
    try {
      chat.steer()
      await vi.waitFor(() => expect(chat.cancel).toHaveBeenCalledTimes(1))
      expect(chat.requestExtension).not.toHaveBeenCalled()
    } finally {
      await chat.dispose()
    }
  })
})
