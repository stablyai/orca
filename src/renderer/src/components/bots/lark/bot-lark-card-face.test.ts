import { describe, expect, it } from 'vitest'
import type { BotLarkApp } from '../../../../../shared/bot-types'
import { larkCardFace } from './bot-lark-card-face'

const APP: BotLarkApp = {
  appId: 'cli_a1b2c3d4e5f60001',
  region: 'feishu',
  botName: 'Scout',
  tenantName: 'Northstar Labs',
  ownerOpenId: 'ou_owner_maya',
  ownerName: 'Maya Lin'
}

describe('larkCardFace', () => {
  it('distinguishes connected, pending-admin, disconnected, and pairing-needed states', () => {
    expect(
      larkCardFace(APP, {
        status: 'ready',
        lark: {
          apps: [
            {
              ...APP,
              botId: 'bot-scout',
              wsState: 'connected',
              groupMsgStatus: 'active'
            }
          ]
        }
      })
    ).toMatchObject({ kind: 'connected', status: null, description: 'installed by Maya Lin' })

    expect(
      larkCardFace(APP, {
        status: 'ready',
        lark: {
          apps: [
            {
              ...APP,
              botId: 'bot-scout',
              wsState: 'connected',
              groupMsgStatus: 'pending_admin'
            }
          ]
        }
      })
    ).toMatchObject({
      kind: 'pending-admin',
      status: { tone: 'warning', listOnly: true }
    })

    expect(
      larkCardFace(APP, {
        status: 'ready',
        lark: {
          apps: [
            {
              ...APP,
              botId: 'bot-scout',
              wsState: 'disconnected',
              groupMsgStatus: 'active'
            }
          ]
        }
      })
    ).toMatchObject({ kind: 'disconnected', status: { tone: 'attention' } })

    expect(
      larkCardFace(
        { ...APP, ownerOpenId: undefined },
        {
          status: 'ready',
          lark: {
            apps: [
              {
                ...APP,
                ownerOpenId: undefined,
                botId: 'bot-scout',
                wsState: 'connected',
                pairingCode: '482913'
              }
            ]
          }
        }
      )
    ).toMatchObject({ kind: 'pairing-needed', status: { tone: 'attention' } })
  })
})
