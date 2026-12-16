import { describe, expect, it } from 'vitest'
import { readAgentMessageSource } from './agent-session-message-source'

describe('readAgentMessageSource', () => {
  it('preserves long delivery ids accepted by the connector schema', () => {
    const longDeliveryId = `delivery-${'x'.repeat(180)}`
    const parsed = readAgentMessageSource({
      kind: 'agent',
      senders: [
        {
          party: { address: 'worker_1', terminalHandle: null, orcaSessionId: null },
          relation: 'worker',
          toConversation: true,
          answerDeliveryId: longDeliveryId,
          name: 'worker'
        }
      ]
    })
    expect(parsed?.senders[0]?.answerDeliveryId).toBe(longDeliveryId)
  })
})
