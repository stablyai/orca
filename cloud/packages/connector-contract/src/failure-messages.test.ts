import { expect, it } from 'vitest'
import { ConnectorReplyEventSchema } from './event-messages.js'

it('keeps a failed reply but drops private or forged reasons from older or untrusted writers', () => {
  const reply = {
    kind: 'reply',
    conversation: {source:'slack',externalId:'T0TEAM:C0CHANNEL:1.0:U0BOT'},
    deliveryIds: ['d1'],
    answerDeliveryId: 'd1',
    outcome: 'failed'
  }
  const read = (providerError: unknown) => ConnectorReplyEventSchema.parse({
    ...reply, failure: {category:'agent_error',providerError}
  }).failure
  const reason = 'Service temporarily unavailable (503)'
  expect(read(reason)).toEqual({category:'agent_error',providerError:reason})
  for (const value of [undefined, 'API Error: 503 All accounts are temporarily unavailable', `${reason} <!channel>`, [reason]]) {
    expect(read(value)).toEqual({category:'agent_error'})
  }
})
