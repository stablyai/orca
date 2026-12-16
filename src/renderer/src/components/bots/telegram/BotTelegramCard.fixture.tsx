import { refreshBotTelegram } from '@/lib/bot-telegram-state'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { ConfirmationDialogProvider } from '../../dismiss/confirmation/confirmation-dialog'
import { base } from '../bot-connectors-host-fixture'
import { BotTelegramCard } from './BotTelegramCard'

const LINK = {
  telegramBotId: '777001',
  botUsername: 'scout_a8f29c10fe_bot',
  botName: 'Scout',
  ownerTelegramUserId: '5001',
  ownerName: 'Maya Lin',
  ownerUsername: 'mayalin'
}

const INVENTED_BOT = {
  ...base,
  id: 'bot-scout',
  name: 'Scout',
  telegramBots: [LINK],
  members: [
    { id: '5002', name: 'Daniel Cho', source: 'telegram' as const, workspaceId: '777001' },
    { id: '5003', name: 'Priya Nair', source: 'telegram' as const, workspaceId: '777001' }
  ]
}

function makeSetup(livePatch: Record<string, unknown>) {
  return () => {
    const api = window.api
    const orig = api.runtime.call
    api.runtime.call = (req: { method: string; params?: unknown }) => {
      if (req.method === 'bots.telegram.state') {
        return Promise.resolve({
          id: 'fixture',
          ok: true,
          _meta: { runtimeId: 'fixture' },
          result: {
            ok: true,
            value: {
              bots: [
                {
                  telegramBotId: '777001',
                  botId: 'bot-scout',
                  botUsername: 'scout_a8f29c10fe_bot',
                  botName: 'Scout',
                  ownerTelegramUserId: '5001',
                  ownerName: 'Maya Lin',
                  ownerUsername: 'mayalin',
                  canReadAllGroupMessages: false,
                  canJoinGroups: true,
                  hasTopicsEnabled: false,
                  hasTopicSidebar: false,
                  pollState: 'connected',
                  ...livePatch
                }
              ]
            }
          }
        })
      }
      return orig(req)
    }
    void refreshBotTelegram('local')
  }
}

export const privacyOn = defineFixture({
  width: 440,
  setup: makeSetup({ canReadAllGroupMessages: false, pollState: 'connected' }),
  render: () => (
    <ConfirmationDialogProvider>
      <div className="bg-background p-4">
        <BotTelegramCard bot={INVENTED_BOT} link={LINK} defaultOpen />
      </div>
    </ConfirmationDialogProvider>
  )
})

export const privacyOff = defineFixture({
  width: 440,
  setup: makeSetup({ canReadAllGroupMessages: true, pollState: 'connected' }),
  render: () => (
    <ConfirmationDialogProvider>
      <div className="bg-background p-4">
        <BotTelegramCard bot={INVENTED_BOT} link={LINK} defaultOpen />
      </div>
    </ConfirmationDialogProvider>
  )
})

export const privateTopicsOn = defineFixture({
  width: 440,
  setup: makeSetup({
    canReadAllGroupMessages: true,
    hasTopicsEnabled: true,
    hasTopicSidebar: true,
    pollState: 'connected'
  }),
  render: () => (
    <ConfirmationDialogProvider>
      <div className="bg-background p-4">
        <BotTelegramCard bot={INVENTED_BOT} link={LINK} defaultOpen />
      </div>
    </ConfirmationDialogProvider>
  )
})

export const conflict = defineFixture({
  width: 440,
  setup: makeSetup({ canReadAllGroupMessages: true, pollState: 'conflict' }),
  render: () => (
    <ConfirmationDialogProvider>
      <div className="bg-background p-4">
        <BotTelegramCard bot={INVENTED_BOT} link={LINK} defaultOpen />
      </div>
    </ConfirmationDialogProvider>
  )
})
