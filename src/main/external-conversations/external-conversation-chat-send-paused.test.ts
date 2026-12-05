import { beforeEach, describe, expect, it, vi } from 'vitest'
import { agentSessionFailureFact } from '../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../shared/agent-session/failures/agent-session-failure-words'
import { sendAgentTurn } from '../runtime/orchestration/turn-delivery/send-agent-turn'
import { ChatDeliveries } from './external-conversation-chat-delivery'
import { deliverToChat } from './external-conversation-chat-send'

vi.mock('../runtime/orchestration/turn-delivery/send-agent-turn', () => ({
  sendAgentTurn: vi.fn()
}))

// The ACK a delivery gets when the pause refused its send before it reached the agent: one outcome
// per delivery (P1-R5). With an outbox row, the reply (not_found) is that outcome, so the ACK accepts.
const PAUSED = agentSessionFailureFact('selectionUnavailableAfterSignInChange', {
  selection: { which: 'model', model: 'Gemini 4 Neon' }
})
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: deliverToChat reads only the conversation's fence from the chat.
const chat = { deps: { store: { getConversation: () => ({ currentFence: 1 }) } } } as never
const link = (source: string) =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the send reads only these link members.
  ({
    source,
    externalId: `${source}:T1:C1:1.2`,
    sessionId: 'chat-1',
    agent: 'antigravity'
  }) as never

beforeEach(() => {
  vi.mocked(sendAgentTurn).mockResolvedValue({
    kind: 'sent',
    submission: {
      clientMessageId: 'm1',
      fence: 1,
      payloadFingerprint: 'm1',
      dispatchState: 'rejected',
      providerItemId: null,
      ...agentSessionFailureWords(PAUSED, { surface: 'rejection' }),
      submittedAt: 1,
      resolvedAt: 2
    }
  })
})

const deliver = (source: string, outboxed: boolean) =>
  deliverToChat(chat, link(source), {
    text: 'fix it',
    signal: new AbortController().signal,
    ...(outboxed ? { reply: { account: 'account-a' }, deliveryId: 'd1' } : {})
  })

it('accepts a paused Slack delivery whose outbox row tells it, with no refusal or failure', async () => {
  expect(await deliver('slack', true)).toEqual({ outcome: 'accepted', ranNoTurn: true })
})

// The ACK accepts, yet no turn comes: the chat keeps no delivery mark, so a later local turn (the
// card's Retry, a message typed in Orca) is never told to the thread as this delivery's answer.
it('keeps no delivery mark for a paused delivery it accepted', async () => {
  const link = vi.fn()
  const deliveries = new ChatDeliveries(link)
  const chats = { current: () => chat, ensure: async () => chat, onChanged: () => () => {} }
  const sent = await deliveries.deliver(
    chats,
    { source: 'slack', externalId: 'T1:C1:1.2:UBOT' },
    { worktreeId: 'home', sessionId: 'chat-1', agent: 'antigravity' },
    {
      text: 'fix it',
      deliveryId: 'd1',
      reply: { account: 'account-a' },
      signal: new AbortController().signal
    }
  )
  expect(sent).toEqual({ outcome: 'accepted' })
  expect(deliveries.pending('chat-1')).toBe(false)
  expect(deliveries.origin('chat-1', null)).toBe('local')
  expect(link).not.toHaveBeenCalled()
})

it('still refuses one with no outbox row, and never with model_unavailable', async () => {
  const refusedAck = await deliver('slack', false)
  expect(refusedAck).toMatchObject({ outcome: 'refused' })
  expect(JSON.stringify(refusedAck)).not.toContain('model_unavailable')
})

// The stale pending receipt: the ACK found the send pending, and the pause refused it (its end
// already heard) before the chat marked the delivery. Once marked, the chat reads the send and
// drops the mark, so no later local turn is told as this delivery's answer.
it.each([
  ['already refused by the pause', 'rejected' as const, false],
  ['still pending', 'pending' as const, true]
])(
  'a delivery ACKed while its send was pending and %s keeps a mark only if still pending',
  async (_c, state, marked) => {
    const pending = {
      clientMessageId: 'm1',
      fence: 1,
      payloadFingerprint: 'm1',
      dispatchState: 'pending' as const,
      providerItemId: null,
      reason: null,
      submittedAt: 1,
      resolvedAt: null
    }
    vi.mocked(sendAgentTurn).mockResolvedValue({ kind: 'sent', submission: pending })
    const stored =
      state === 'rejected'
        ? {
            ...pending,
            dispatchState: 'rejected' as const,
            ...agentSessionFailureWords(PAUSED, { surface: 'rejection' }),
            resolvedAt: 2
          }
        : pending
    const submission = vi.fn(async () => stored)
    const host = {
      deps: { store: { getConversation: () => ({ currentFence: 1 }) } },
      journalReads: async () => ({ submission })
    }
    const deliveries = new ChatDeliveries(vi.fn())
    const chats = {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: delivery reads only the store and the send's journal row.
      current: () => host as never,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: as above.
      ensure: async () => host as never,
      onChanged: () => () => {}
    }
    expect(
      await deliveries.deliver(
        chats,
        { source: 'slack', externalId: 'T1:C1:1.2:UBOT' },
        { worktreeId: 'home', sessionId: 'chat-1', agent: 'antigravity' },
        {
          text: 'fix it',
          deliveryId: 'd1',
          reply: { account: 'account-a' },
          signal: new AbortController().signal
        }
      )
    ).toEqual({ outcome: 'accepted' })
    // The chat read the send once marked; what it found decides the mark.
    await vi.waitFor(() => expect(submission).toHaveBeenCalledTimes(1))
    await submission.mock.results[0]!.value
    await vi.waitFor(() => expect(deliveries.pending('chat-1')).toBe(marked))
  }
)

// The paused cleanup removes only its own attempt's mark and admission: a later delivery's mark, or
// one set after a clear, stays.
describe('the paused cleanup of a pending receipt (S2)', () => {
  const sendOf = (clientMessageId: string, dispatchState: 'pending' | 'accepted') => ({
    clientMessageId,
    fence: 1,
    payloadFingerprint: clientMessageId,
    dispatchState,
    providerItemId: null,
    reason: null,
    submittedAt: 1,
    resolvedAt: dispatchState === 'pending' ? null : 2
  })
  const pausedA = {
    ...sendOf('a', 'pending'),
    dispatchState: 'rejected' as const,
    ...agentSessionFailureWords(PAUSED, { surface: 'rejection' }),
    resolvedAt: 2
  }

  /** The cleanup's read and its continuation, all microtasks: no clock involved. */
  const settled = async () => {
    for (let turn = 0; turn < 20; turn++) {
      await Promise.resolve()
    }
  }

  /** As the host takes a send: its admission runs (beforeRun), then the receipt returns. */
  const admitting = (submission: ReturnType<typeof sendOf>) =>
    vi.mocked(sendAgentTurn).mockImplementationOnce(async (input) => {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: connector sends are structured-session turns, whose turn carries beforeRun.
      await (input as { turn?: { beforeRun?: () => unknown } }).turn?.beforeRun?.()
      return { kind: 'sent', submission }
    })

  function setup() {
    let release: (value: typeof pausedA) => void = () => {}
    const delayed = new Promise<typeof pausedA>((resolve) => {
      release = resolve
    })
    const submission = vi.fn((id: string) => (id === 'a' ? delayed : Promise.resolve(undefined)))
    const host = {
      deps: { store: { getConversation: () => ({ currentFence: 1 }) } },
      journalReads: async () => ({ submission })
    }
    const deliveries = new ChatDeliveries(vi.fn())
    const chats = {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: delivery reads only the store and the send's journal row.
      current: () => host as never,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: as above.
      ensure: async () => host as never,
      onChanged: () => () => {}
    }
    const deliver = (deliveryId: string) =>
      deliveries.deliver(
        chats,
        { source: 'slack', externalId: 'T1:C1:1.2:UBOT' },
        { worktreeId: 'home', sessionId: 'chat-1', agent: 'antigravity' },
        {
          text: deliveryId,
          deliveryId,
          reply: { account: 'account-a' },
          signal: new AbortController().signal
        }
      )
    return { deliveries, deliver, submission, release: () => release(pausedA) }
  }

  it('keeps a later accepted delivery’s mark when the paused read resolves after it', async () => {
    const t = setup()
    admitting(sendOf('a', 'pending'))
    await t.deliver('d-a')
    admitting(sendOf('b', 'accepted'))
    await t.deliver('d-b')
    t.release()
    await vi.waitFor(() => expect(t.submission).toHaveBeenCalledWith('a'))
    await settled()
    expect(t.deliveries.pending('chat-1')).toBe(true)
    // A's admission is gone, so B's turn start names B alone; its end reads B's mark as its own.
    expect(t.deliveries.started('chat-1', Number.MAX_SAFE_INTEGER)).toBe('d-b')
    expect(t.deliveries.origin('chat-1', null)).toBe('delivery')
  })

  it('keeps an earlier accepted delivery’s mark when a paused one joins it', async () => {
    const t = setup()
    admitting(sendOf('b', 'accepted'))
    await t.deliver('d-b')
    admitting(sendOf('a', 'pending'))
    await t.deliver('d-a')
    t.release()
    await vi.waitFor(() => expect(t.submission).toHaveBeenCalledWith('a'))
    await settled()
    expect(t.deliveries.pending('chat-1')).toBe(true)
  })

  it('drops the mark the paused delivery alone held', async () => {
    const t = setup()
    admitting(sendOf('a', 'pending'))
    await t.deliver('d-a')
    t.release()
    await vi.waitFor(() => expect(t.submission).toHaveBeenCalledWith('a'))
    await settled()
    expect(t.deliveries.pending('chat-1')).toBe(false)
  })

  it('never removes a mark set after a clear', async () => {
    const t = setup()
    admitting(sendOf('a', 'pending'))
    await t.deliver('d-a')
    t.deliveries.clear()
    admitting(sendOf('c', 'accepted'))
    await t.deliver('d-c')
    t.release()
    await vi.waitFor(() => expect(t.submission).toHaveBeenCalledWith('a'))
    await settled()
    expect(t.deliveries.pending('chat-1')).toBe(true)
  })
})
