import { describe, expect, it } from 'vitest'
import {
  SLACK_CARD_LIMITS as CLOUD_LIMITS,
  validateSlackCard as validateCloudCard
} from '../../../cloud/packages/connector-contract/src/slack-card'
import { CONNECTOR_CLOUD_REPLY_CARD_FEATURE } from '../../shared/connector-cloud-features'
import { ConnectorActionArgs } from '../../shared/connector-action-contract'
import { SLACK_CARD_LIMITS, validateSlackCard } from '../../shared/connector-slack-card'

describe('slack reply card contract parity', () => {
  it('matches limits and feature constant between cloud contract and machine mirror', () => {
    expect(SLACK_CARD_LIMITS).toEqual(CLOUD_LIMITS)
    expect(CONNECTOR_CLOUD_REPLY_CARD_FEATURE).toBe('reply.card')
  })

  it('parses card args through the machine ConnectorActionArgs mirror and matches cloud validation', () => {
    const validCard = {
      title: '  Release status  ',
      blocks: [
        { type: 'text', text: 'Green' },
        { type: 'table', caption: 'Services', columns: ['Name', 'Ms'], rows: [['api', 42]] },
        {
          type: 'chart',
          title: 'Errors',
          chart: { kind: 'bar', categories: ['Mon'], series: [{ name: 'api', values: [0] }] }
        }
      ]
    }
    const invalidCard = {
      title: 'Bad',
      blocks: [
        { type: 'button', label: 'No' },
        { type: 'image', url: 'http://example.com/a.png', alt: 'A' }
      ]
    }

    expect(validateSlackCard(validCard)).toEqual(validateCloudCard(validCard))
    expect(validateSlackCard(invalidCard)).toEqual(validateCloudCard(invalidCard))

    const parsed = ConnectorActionArgs.safeParse({ card: validCard, postId: 'p-1' })
    expect(parsed.success).toBe(true)
    if (parsed.success) {
      expect(parsed.data.card?.title).toBe('Release status')
    }
  })
})
