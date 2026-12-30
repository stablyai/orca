import { expect, it } from 'vitest'
import { SYSTEM_NOTE_TURN } from '../../shared/agent-session/journal/journal-connector-reply'
import { replyEventsOf } from './connector-reply-outbox'

const row = (deliveryId: string, turnStartedAt: number) => ({
  account: 'acct-1',
  deliveryId,
  conversation: { source: 'slack', externalId: 'D1' },
  sessionId: 'chat-1',
  epoch: 'epoch-1',
  messageId: deliveryId,
  queued: false,
  fill: {
    outcome: 'answered' as const,
    answerDeliveryId: deliveryId,
    prose: 'New chat started.',
    turnStartedAt,
    filledAt: 1
  }
})

it("marks only Orca's own line, so an agent saying the same words stays its own answer", () => {
  const [line, answer] = replyEventsOf([row('m1', SYSTEM_NOTE_TURN), row('m2', 1_700_000_000_000)])
  expect(line).toMatchObject({ outcome: 'answered', prose: 'New chat started.', systemNote: true })
  expect(answer).not.toHaveProperty('systemNote')
})
