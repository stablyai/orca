import { describe, expect, it } from 'vitest'
import { CONNECTOR_CONNECT_SOURCES as CLOUD_CONNECT_SOURCES } from '../../../cloud/packages/connector-contract/src/connect-messages'
import { CONNECTOR_CONNECT_SOURCES } from '../../shared/connectors/connector-cloud-contract'
import { ConnectorLinksResponseSchema } from '../../shared/connectors/connector-links-contract'
import { CONNECTOR_BOT_PROGRESS_MESSAGE_CHOICES } from '../../../cloud/packages/connector-contract/src/bot-progress-message'
import { BOT_SLACK_PROGRESS_CHOICES } from '../../shared/bots/bot-slack-progress'

// src/shared copies the cloud contract (the CLI can't reach cloud files); a copy that drifts sends
// trips to routes the cloud doesn't serve. Cloud may add a newer source before desktop exposes it.
describe('mirrored connector constants', () => {
  it('lists only connect sources the cloud serves', () => {
    for (const source of CONNECTOR_CONNECT_SOURCES) {
      expect(CLOUD_CONNECT_SOURCES).toContain(source)
    }
  })

  it('skips unknown future link sources on older desktops', () => {
    const parsed = ConnectorLinksResponseSchema.parse({
      links: [
        {
          source: 'github',
          workspaceId: 'github.com',
          workspaceName: '',
          userId: '10001',
          name: 'example',
          linkedAt: 1_800_000_000_000
        },
        {
          source: 'future_chat',
          workspaceId: 'future.example',
          workspaceName: '',
          userId: '200000000000000002',
          name: 'Example User',
          linkedAt: 1_800_000_000_000
        }
      ]
    })
    expect(parsed.links).toEqual([
      {
        source: 'github',
        workspaceId: 'github.com',
        workspaceName: '',
        userId: '10001',
        name: 'example',
        linkedAt: 1_800_000_000_000
      }
    ])
  })

  it("lists the bot's progress message choices the cloud reads", () => {
    expect(BOT_SLACK_PROGRESS_CHOICES).toEqual(CONNECTOR_BOT_PROGRESS_MESSAGE_CHOICES)
  })
})
