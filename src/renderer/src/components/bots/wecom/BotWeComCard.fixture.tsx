import { refreshBotWeCom } from '@/lib/bot-wecom-state'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { ConfirmationDialogProvider } from '../../dismiss/confirmation/confirmation-dialog'
import { base } from '../bot-connectors-host-fixture'
import { BotWeComCard } from './BotWeComCard'

/** Invented: a made-up BotID, no Secret, a fake owner. */
const LINK = {
  wecomBotId: 'wb-demo-A7fQ2x',
  botName: 'Scout',
  ownerWecomUserId: 'zhangsan.demo',
  ownerName: 'Maya Lin'
}

const INVENTED_BOT = {
  ...base,
  id: 'bot-scout',
  name: 'Scout',
  wecomBots: [LINK],
  members: []
}

function makeSetup(livePatch: Record<string, unknown>) {
  return () => {
    const api = window.api
    const orig = api.runtime.call
    api.runtime.call = (req: { method: string; params?: unknown }) => {
      if (req.method === 'bots.wecom.state') {
        return Promise.resolve({
          id: 'fixture',
          ok: true,
          _meta: { runtimeId: 'fixture' },
          result: {
            ok: true,
            value: {
              bots: [
                {
                  wecomBotId: 'wb-demo-A7fQ2x',
                  botId: 'bot-scout',
                  botName: 'Scout',
                  ownerWecomUserId: 'zhangsan.demo',
                  ownerName: 'Maya Lin',
                  connectionState: 'connected',
                  lastInboundMessageAt: Date.UTC(2026, 0, 5, 9, 30),
                  ...livePatch
                }
              ]
            }
          }
        })
      }
      return orig(req)
    }
    void refreshBotWeCom('local')
  }
}

export const connected = defineFixture({
  width: 460,
  setup: makeSetup({}),
  render: () => (
    <ConfirmationDialogProvider>
      <div className="bg-background p-4">
        <BotWeComCard bot={INVENTED_BOT} link={LINK} defaultOpen />
      </div>
    </ConfirmationDialogProvider>
  )
})

export const awaitingOwner = defineFixture({
  width: 460,
  setup: makeSetup({
    ownerWecomUserId: undefined,
    ownerName: undefined,
    connectionState: 'connected',
    pairingCode: '418203'
  }),
  render: () => (
    <ConfirmationDialogProvider>
      <div className="bg-background p-4">
        <BotWeComCard
          bot={INVENTED_BOT}
          link={{ wecomBotId: 'wb-demo-A7fQ2x', botName: 'Scout' }}
          defaultOpen
        />
      </div>
    </ConfirmationDialogProvider>
  )
})

export const takenOver = defineFixture({
  width: 460,
  setup: makeSetup({ connectionState: 'taken_over', failureReason: 'takeover' }),
  render: () => (
    <ConfirmationDialogProvider>
      <div className="bg-background p-4">
        <BotWeComCard bot={INVENTED_BOT} link={LINK} defaultOpen />
      </div>
    </ConfirmationDialogProvider>
  )
})

export const credentialRefused = defineFixture({
  width: 460,
  setup: makeSetup({ connectionState: 'failed', failureReason: 'auth_error' }),
  render: () => (
    <ConfirmationDialogProvider>
      <div className="bg-background p-4">
        <BotWeComCard bot={INVENTED_BOT} link={LINK} defaultOpen />
      </div>
    </ConfirmationDialogProvider>
  )
})
