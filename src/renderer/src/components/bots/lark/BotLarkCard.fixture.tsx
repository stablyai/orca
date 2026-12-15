import { defineFixture } from '../../../component-fixtures/component-fixture'
import { refreshBotLark } from '@/lib/bot-lark-state'
import { ConfirmationDialogProvider } from '../../dismiss/confirmation/confirmation-dialog'
import { base } from '../bot-connectors-host-fixture'
import type { Bot, BotLarkApp } from '../../../../../shared/bot-types'
import type { ConnectorLarkAppStatus } from '../../../../../shared/connector-bot-lark-contract'
import { useAppStore } from '@/store'
import { BotLarkCard } from './BotLarkCard'

const APP_RECORD: BotLarkApp = {
  appId: 'cli_a1b2c3d4e5f60001',
  region: 'feishu',
  botName: 'Scout',
  tenantName: 'Northstar Labs',
  ownerOpenId: 'ou_owner_maya',
  ownerName: 'Maya Lin'
}

const APP_SECOND: BotLarkApp = {
  ...APP_RECORD,
  appId: 'cli_b1b2c3d4e5f60002',
  botName: 'Scout Two'
}

/** Shots fix the UI language, whatever this computer's is, so the same shot can be retaken. */
function shotsIn(locale: 'en' | 'zh'): () => void {
  return () => {
    const settings = useAppStore.getState().settings
    useAppStore.setState({ settings: settings ? { ...settings, uiLanguage: locale } : settings })
  }
}

const INVENTED_BOT: Bot = {
  ...base,
  id: 'bot-scout',
  name: 'Scout',
  larkApps: [APP_RECORD],
  members: [
    { id: 'ou_daniel', name: 'Daniel Cho', source: 'lark', workspaceId: APP_RECORD.appId },
    { id: 'ou_priya', name: 'Priya Nair', source: 'lark', workspaceId: APP_RECORD.appId }
  ]
}

function stubLarkHost(live: ConnectorLarkAppStatus): void {
  const prev = window.api.runtime.call
  Reflect.set(window.api, 'runtime', {
    ...window.api.runtime,
    call: async (args: { method: string; params?: unknown }) => {
      if (args.method === 'bots.lark.state') {
        return { ok: true, result: { ok: true, value: { apps: [live] } } }
      }
      if (args.method === 'bots.lark.people') {
        return {
          ok: true,
          result: {
            ok: true,
            value: {
              people: [
                { openId: 'ou_daniel', name: 'Daniel Cho' },
                { openId: 'ou_priya', name: 'Priya Nair' }
              ]
            }
          }
        }
      }
      return prev(args)
    }
  })
  void refreshBotLark('local')
}

function stubTwoLarkApps(): void {
  const prev = window.api.runtime.call
  Reflect.set(window.api, 'runtime', {
    ...window.api.runtime,
    call: async (args: { method: string; params?: unknown }) => {
      if (args.method === 'bots.lark.state') {
        return {
          ok: true,
          result: {
            ok: true,
            value: {
              apps: [APP_RECORD, APP_SECOND].map((app) => ({
                ...app,
                botId: INVENTED_BOT.id,
                groupMsgStatus: 'active',
                wsState: 'connected'
              }))
            }
          }
        }
      }
      return prev(args)
    }
  })
  void refreshBotLark('local')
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
  setup: () =>
    stubLarkHost({
      ...APP_RECORD,
      botId: INVENTED_BOT.id,
      groupMsgStatus: 'active',
      wsState: 'connected'
    }),
  render: () => (
    <Frame>
      <BotLarkCard bot={INVENTED_BOT} app={APP_RECORD} defaultOpen />
    </Frame>
  )
})

export const pendingAdmin = defineFixture({
  width: 440,
  setup: () =>
    stubLarkHost({
      ...APP_RECORD,
      botId: INVENTED_BOT.id,
      groupMsgStatus: 'pending_admin',
      appEnabled: true,
      wsState: 'connected'
    }),
  render: () => (
    <Frame>
      <BotLarkCard bot={INVENTED_BOT} app={APP_RECORD} defaultOpen />
    </Frame>
  )
})

export const failedAuth = defineFixture({
  width: 440,
  setup: () =>
    stubLarkHost({
      ...APP_RECORD,
      botId: INVENTED_BOT.id,
      groupMsgStatus: 'active',
      wsState: 'failed',
      wsFailureReason: 'auth_error'
    }),
  render: () => (
    <Frame>
      <BotLarkCard bot={INVENTED_BOT} app={APP_RECORD} defaultOpen />
    </Frame>
  )
})

export const failedRetrying = defineFixture({
  width: 440,
  setup: () =>
    stubLarkHost({
      ...APP_RECORD,
      botId: INVENTED_BOT.id,
      groupMsgStatus: 'active',
      wsState: 'failed',
      wsFailureReason: 'other'
    }),
  render: () => (
    <Frame>
      <BotLarkCard bot={INVENTED_BOT} app={APP_RECORD} defaultOpen />
    </Frame>
  )
})

export const reconnecting = defineFixture({
  width: 440,
  setup: () =>
    stubLarkHost({
      ...APP_RECORD,
      botId: INVENTED_BOT.id,
      groupMsgStatus: 'active',
      wsState: 'reconnecting'
    }),
  render: () => (
    <Frame>
      <BotLarkCard bot={INVENTED_BOT} app={APP_RECORD} defaultOpen />
    </Frame>
  )
})

const TWO_APPS: Bot = { ...INVENTED_BOT, larkApps: [APP_RECORD, APP_SECOND] }

/** Proactive messages choose one app: the preferred one says so, the other offers to become it. */
export const preferredApp = defineFixture({
  width: 440,
  setup: () => {
    shotsIn('en')()
    stubTwoLarkApps()
  },
  render: () => (
    <Frame>
      <BotLarkCard
        bot={{ ...TWO_APPS, preferredLarkAppId: APP_RECORD.appId }}
        app={APP_RECORD}
        defaultOpen
      />
    </Frame>
  )
})

export const preferredElsewhere = defineFixture({
  width: 440,
  setup: () => {
    shotsIn('en')()
    stubTwoLarkApps()
  },
  render: () => (
    <Frame>
      <BotLarkCard
        bot={{ ...TWO_APPS, preferredLarkAppId: APP_SECOND.appId }}
        app={APP_RECORD}
        defaultOpen
      />
    </Frame>
  )
})

export const noPreferredApp = defineFixture({
  width: 440,
  setup: () => {
    shotsIn('en')()
    stubTwoLarkApps()
  },
  render: () => (
    <Frame>
      <BotLarkCard bot={TWO_APPS} app={APP_RECORD} defaultOpen />
    </Frame>
  )
})

export const preferredAppGone = defineFixture({
  width: 440,
  setup: () => {
    shotsIn('en')()
    stubLarkHost({
      ...APP_RECORD,
      botId: INVENTED_BOT.id,
      groupMsgStatus: 'active',
      wsState: 'connected'
    })
  },
  render: () => (
    <Frame>
      <BotLarkCard
        bot={{ ...INVENTED_BOT, preferredLarkAppId: 'cli_cccccccccccccccc' }}
        app={APP_RECORD}
        defaultOpen
      />
    </Frame>
  )
})

/** A lone app already sends: nothing to choose (English), and the same in Chinese. */
export const onlyApp = defineFixture({
  width: 440,
  setup: () => {
    shotsIn('en')()
    stubLarkHost({
      ...APP_RECORD,
      botId: INVENTED_BOT.id,
      groupMsgStatus: 'active',
      wsState: 'connected'
    })
  },
  render: () => (
    <Frame>
      <BotLarkCard bot={{ ...INVENTED_BOT, larkApps: [APP_RECORD] }} app={APP_RECORD} defaultOpen />
    </Frame>
  )
})

export const zhPreferredApp = defineFixture({
  width: 440,
  setup: () => {
    shotsIn('zh')()
    stubTwoLarkApps()
  },
  render: () => (
    <Frame>
      <BotLarkCard
        bot={{ ...TWO_APPS, preferredLarkAppId: APP_RECORD.appId }}
        app={APP_RECORD}
        defaultOpen
      />
    </Frame>
  )
})

export const zhPreferredElsewhere = defineFixture({
  width: 440,
  setup: () => {
    shotsIn('zh')()
    stubTwoLarkApps()
  },
  render: () => (
    <Frame>
      <BotLarkCard
        bot={{ ...TWO_APPS, preferredLarkAppId: APP_SECOND.appId }}
        app={APP_RECORD}
        defaultOpen
      />
    </Frame>
  )
})

export const zhPreferredAppGone = defineFixture({
  width: 440,
  setup: () => {
    shotsIn('zh')()
    stubLarkHost({
      ...APP_RECORD,
      botId: INVENTED_BOT.id,
      groupMsgStatus: 'active',
      wsState: 'connected'
    })
  },
  render: () => (
    <Frame>
      <BotLarkCard
        bot={{ ...INVENTED_BOT, preferredLarkAppId: 'cli_cccccccccccccccc' }}
        app={APP_RECORD}
        defaultOpen
      />
    </Frame>
  )
})

export const zhOnlyApp = defineFixture({
  width: 440,
  setup: () => {
    shotsIn('zh')()
    stubLarkHost({
      ...APP_RECORD,
      botId: INVENTED_BOT.id,
      groupMsgStatus: 'active',
      wsState: 'connected'
    })
  },
  render: () => (
    <Frame>
      <BotLarkCard bot={{ ...INVENTED_BOT, larkApps: [APP_RECORD] }} app={APP_RECORD} defaultOpen />
    </Frame>
  )
})

/** The preferred app the host lists without an owner: it must still be paired before it can post. */
export const preferredAppNeedsPairing = defineFixture({
  width: 440,
  setup: () => {
    shotsIn('en')()
    stubLarkHost({
      ...APP_RECORD,
      ownerOpenId: undefined,
      ownerName: undefined,
      pairingCode: '246810',
      botId: INVENTED_BOT.id,
      groupMsgStatus: 'active',
      wsState: 'connected'
    })
  },
  render: () => (
    <Frame>
      <BotLarkCard
        bot={{ ...TWO_APPS, preferredLarkAppId: APP_RECORD.appId }}
        app={APP_RECORD}
        defaultOpen
      />
    </Frame>
  )
})

export const zhPreferredAppNeedsPairing = defineFixture({
  width: 440,
  setup: () => {
    shotsIn('zh')()
    stubLarkHost({
      ...APP_RECORD,
      ownerOpenId: undefined,
      ownerName: undefined,
      pairingCode: '246810',
      botId: INVENTED_BOT.id,
      groupMsgStatus: 'active',
      wsState: 'connected'
    })
  },
  render: () => (
    <Frame>
      <BotLarkCard
        bot={{ ...TWO_APPS, preferredLarkAppId: APP_RECORD.appId }}
        app={APP_RECORD}
        defaultOpen
      />
    </Frame>
  )
})
