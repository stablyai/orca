import { refreshBotWeCom } from '@/lib/bot-wecom-state'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { ConfirmationDialogProvider } from '../../dismiss/confirmation/confirmation-dialog'
import { base } from '../connectors/bot-connectors-host-fixture'
import type { Bot, BotWeComLink } from '#shared/bot-types'
import type { ConnectorWeComBotStatus } from '#shared/connector-bot-wecom-contract'
import { BotWeComCard } from './BotWeComCard'

const LINK: BotWeComLink = {
  wecomBotId: 'wb_demo_00000001',
  botName: 'WeCom Scout',
  ownerWeComUserId: 'demo_owner',
  ownerName: 'Demo Owner'
}

const BOT: Bot = {
  ...base,
  id: 'bot-wecom-scout',
  name: 'Scout',
  slack: null,
  slackApps: [],
  linearWorkspaces: [],
  github: null,
  google: false,
  wecomBots: [LINK],
  members: [
    { id: 'user_daniel', name: 'Daniel Cho', source: 'wecom', workspaceId: LINK.wecomBotId },
    { id: 'user_priya', name: 'Priya Nair', source: 'wecom', workspaceId: LINK.wecomBotId },
    {
      id: 'chat_team01',
      name: 'Product Eng',
      source: 'wecom',
      workspaceId: LINK.wecomBotId,
      kind: 'group'
    }
  ]
}

function stubWeComHost(live: ConnectorWeComBotStatus): void {
  const prev = window.api.runtime.call
  Reflect.set(window.api, 'runtime', {
    ...window.api.runtime,
    call: async (args: { method: string; params?: unknown }) => {
      if (args.method === 'bots.wecom.state') {
        return { ok: true, result: { ok: true, value: { bots: [live] } } }
      }
      if (args.method === 'bots.wecom.people') {
        return {
          ok: true,
          result: {
            ok: true,
            value: {
              people: [
                { userId: 'user_daniel', name: 'Daniel Cho' },
                { userId: 'user_priya', name: 'Priya Nair' }
              ]
            }
          }
        }
      }
      return prev(args)
    }
  })
  void refreshBotWeCom('local')
}

function Frame({ children }: { children: React.ReactNode }) {
  return (
    <ConfirmationDialogProvider>
      <div className="bg-background p-4">{children}</div>
    </ConfirmationDialogProvider>
  )
}

export const connected = defineFixture({
  width: 460,
  setup: () =>
    stubWeComHost({
      ...LINK,
      botId: BOT.id,
      connectionState: 'connected'
    }),
  render: () => (
    <Frame>
      <BotWeComCard bot={BOT} link={LINK} defaultOpen />
    </Frame>
  )
})

export const pendingClaim = defineFixture({
  width: 460,
  setup: () =>
    stubWeComHost({
      wecomBotId: LINK.wecomBotId,
      botId: BOT.id,
      botName: 'WeCom Scout',
      connectionState: 'connected',
      pairingCode: '882314'
    }),
  render: () => (
    <Frame>
      <BotWeComCard
        bot={{ ...BOT, wecomBots: [{ wecomBotId: LINK.wecomBotId, botName: 'WeCom Scout' }] }}
        link={{ wecomBotId: LINK.wecomBotId, botName: 'WeCom Scout' }}
        defaultOpen
      />
    </Frame>
  )
})

export const reconnecting = defineFixture({
  width: 460,
  setup: () =>
    stubWeComHost({
      ...LINK,
      botId: BOT.id,
      connectionState: 'reconnecting',
      lastError: 'websocket ping timeout'
    }),
  render: () => (
    <Frame>
      <BotWeComCard bot={BOT} link={LINK} defaultOpen />
    </Frame>
  )
})

export const authError = defineFixture({
  width: 460,
  setup: () =>
    stubWeComHost({
      ...LINK,
      botId: BOT.id,
      connectionState: 'auth_error',
      lastError: 'wecom_credentials_rejected'
    }),
  render: () => (
    <Frame>
      <BotWeComCard bot={BOT} link={LINK} defaultOpen />
    </Frame>
  )
})
