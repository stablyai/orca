import { describe, expect, it } from 'vitest'
import {
  CONNECTOR_CLOUD_REPLY_CHOICES_REF_FEATURE,
  ConnectorActionArgsSchema,
  ConnectorDeliverySchema,
  parseConnectorRef
} from './index.js'

describe('reply.choices.ref contract', () => {
  it('exports feature flag, optional delivery choice, clearChoices on edit, and decodes post-item-ask refs', () => {
    expect(CONNECTOR_CLOUD_REPLY_CHOICES_REF_FEATURE).toBe('reply.choices.ref')
    expect(
      ConnectorActionArgsSchema.parse({ text: '❓ #41 Fix · ✓ Answered in Orca', clearChoices: true })
    ).toEqual({ text: '❓ #41 Fix · ✓ Answered in Orca', clearChoices: true })
    expect(
      ConnectorDeliverySchema.parse({
        deliveryId: 'd1',
        seq: 1,
        expiresAt: 1_800_000_000_000,
        conversation: { source: 'slack', externalId: 'T1:C9:1792.9:U5' },
        kind: 'send',
        text: 'Merge now',
        choice: { postId: 'item-ask:u1:6', index: 0 }
      })
    ).toMatchObject({ choice: { postId: 'item-ask:u1:6', index: 0 } })
    expect(parseConnectorRef('slack:T1:C9:1792.9:post-item-ask%3Au1%3A6')).toEqual({
      source: 'slack',
      workspaceId: 'T1',
      containerId: 'C9',
      threadId: '1792.9',
      messageId: 'post-item-ask:u1:6'
    })
  })
})
