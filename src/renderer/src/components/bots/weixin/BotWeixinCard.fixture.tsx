import { defineFixture } from '../../../component-fixtures/component-fixture'
import { refreshBotWeixin } from '@/lib/bot-weixin-state'
import { ConfirmationDialogProvider } from '../../dismiss/confirmation/confirmation-dialog'
import { base } from '../bot-connectors-host-fixture'
import type { Bot, BotWeixinAccount } from '../../../../../shared/bot-types'
import type { ConnectorWeixinAccountStatus } from '../../../../../shared/connector-bot-weixin-contract'
import { BotWeixinCard } from './BotWeixinCard'
import { BotWeixinSetupDialog } from './BotWeixinSetupDialog'

const ACCOUNT: BotWeixinAccount = {
  ilinkBotId: 'ilink_fixture_account',
  botName: 'Orca Scout',
  ownerUserId: 'wxid_fixture_owner',
  ownerName: 'Maya Lin'
}

const INVENTED_BOT: Bot = {
  ...base,
  id: 'bot-scout',
  name: 'Scout',
  weixinAccounts: [ACCOUNT],
  members: []
}

const LIVE: ConnectorWeixinAccountStatus = {
  ...ACCOUNT,
  botId: INVENTED_BOT.id,
  pollState: 'connected'
}

function stubWeixinHost(
  account: ConnectorWeixinAccountStatus,
  login?: Record<string, unknown>
): void {
  const prev = window.api.runtime.call
  Reflect.set(window.api, 'runtime', {
    ...window.api.runtime,
    call: async (args: { method: string; params?: unknown }) => {
      if (args.method === 'bots.weixin.state') {
        return { ok: true, result: { ok: true, value: { accounts: [account] } } }
      }
      if (args.method === 'bots.weixin.pollLogin') {
        return { ok: true, result: { ok: true, value: login ?? { status: 'waiting' } } }
      }
      if (args.method === 'bots.weixin.startLogin') {
        return {
          ok: true,
          result: {
            ok: true,
            value: {
              status: 'waiting',
              qrContent: 'https://liteapp.weixin.qq.com/qrcode/fixture-only-not-a-real-code'
            }
          }
        }
      }
      if (args.method === 'bots.weixin.exportDiagnostics') {
        return { ok: true, result: { ok: true, value: { json: '{}' } } }
      }
      return prev(args)
    }
  })
  void refreshBotWeixin('local')
}

function Frame({ children }: { children: React.ReactNode }) {
  return (
    <ConfirmationDialogProvider>
      <div className="bg-background p-4">{children}</div>
    </ConfirmationDialogProvider>
  )
}

export const connected = defineFixture({
  width: 440,
  setup: () => stubWeixinHost(LIVE),
  render: () => (
    <Frame>
      <BotWeixinCard bot={INVENTED_BOT} account={ACCOUNT} defaultOpen />
    </Frame>
  )
})

export const confirmOwner = defineFixture({
  width: 440,
  setup: () =>
    stubWeixinHost({
      ...LIVE,
      ownerUserId: undefined,
      ownerName: undefined,
      pendingOwnerUserId: 'wxid_fixture_stranger'
    }),
  render: () => (
    <Frame>
      <BotWeixinCard
        bot={{ ...INVENTED_BOT, weixinAccounts: [{ ilinkBotId: ACCOUNT.ilinkBotId }] }}
        account={{ ilinkBotId: ACCOUNT.ilinkBotId }}
        defaultOpen
      />
    </Frame>
  )
})

export const pausedByWeixin = defineFixture({
  width: 440,
  setup: () =>
    stubWeixinHost({
      ...LIVE,
      pollState: 'session_paused',
      sessionPausedUntil: Date.UTC(2026, 11, 14, 21, 40)
    }),
  render: () => (
    <Frame>
      <BotWeixinCard bot={INVENTED_BOT} account={ACCOUNT} defaultOpen />
    </Frame>
  )
})

export const replyPaused = defineFixture({
  width: 440,
  setup: () => stubWeixinHost({ ...LIVE, lastError: 'reply_context_stale' }),
  render: () => (
    <Frame>
      <BotWeixinCard bot={INVENTED_BOT} account={ACCOUNT} defaultOpen />
    </Frame>
  )
})

export const setupScan = defineFixture({
  width: 440,
  setup: () => stubWeixinHost(LIVE),
  render: () => (
    <Frame>
      <BotWeixinSetupDialog bot={INVENTED_BOT} open onOpenChange={() => undefined} />
    </Frame>
  )
})
