import { beforeEach, expect, it, vi } from 'vitest'
import { agentSessionFailureFact } from '../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../shared/agent-session/failures/agent-session-failure-words'
import { sendAgentTurn } from '../runtime/orchestration/turn-delivery/send-agent-turn'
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
  expect(await deliver('slack', true)).toEqual({ outcome: 'accepted' })
})

it('still refuses one with no outbox row, and never with model_unavailable', async () => {
  const refusedAck = await deliver('slack', false)
  expect(refusedAck).toMatchObject({ outcome: 'refused' })
  expect(JSON.stringify(refusedAck)).not.toContain('model_unavailable')
})
