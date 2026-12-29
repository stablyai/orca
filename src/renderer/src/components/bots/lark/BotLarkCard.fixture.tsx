import { defineFixture } from '../../../component-fixtures/component-fixture'
import { refreshBotLark } from '@/lib/bot-lark-state'
import { ConfirmationDialogProvider } from '../../dismiss/confirmation/confirmation-dialog'
import { base } from '../connectors/bot-connectors-host-fixture'
import type { Bot, BotLarkApp } from '../../../../../shared/bot-types'
import type { ConnectorLarkAppStatus } from '../../../../../shared/connector-bot-lark-contract'
import { BotLarkCard } from './BotLarkCard'

const APP_RECORD: BotLarkApp = {
  appId: 'cli_a1b2c3d4e5f60001',
  region: 'feishu',
  botName: 'Scout',
  tenantName: 'Northstar Labs',
  ownerOpenId: 'ou_owner_maya',
  ownerName: 'Maya Lin'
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

function stubLarkHost(live: ConnectorLarkAppStatus, recovery = false): void {
  const prev = window.api.runtime.call
  Reflect.set(window.api, 'runtime', {
    ...window.api.runtime,
    call: async (args: { method: string; params?: unknown }) => {
      if (args.method === 'bots.lark.state') {
        return { ok: true, result: { ok: true, value: { apps: [live] } } }
      }
      if (args.method === 'bots.lark.ownerDm') {
        if (recovery) {
          return {
            ok: true,
            result: {
              ok: true,
              value: {
                selection: { mode: 'independent' },
                sessions: [],
                recovery: { token: 'fixture-only-confirmation' }
              }
            }
          }
        }
        return {
          ok: true,
          result: {
            ok: true,
            value: {
              selection: { mode: 'session', sessionId: 'a210d448-6746-4f40-9602-64aabb00ccdd' },
              sessions: [
                { sessionId: 'a210d448-6746-4f40-9602-64aabb00ccdd', title: 'Launch checklist' },
                { sessionId: 'bb10d448-6746-4f40-9602-64aabb00ccdd', title: 'Quarterly planning' }
              ]
            }
          }
        }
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

export const planLimit = defineFixture({
  width: 440,
  setup: () =>
    stubLarkHost({
      ...APP_RECORD,
      botId: INVENTED_BOT.id,
      groupMsgStatus: 'active',
      overQuota: true,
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

export const ownerDmModes = defineFixture({
  ...connected,
  interact: (frame) => {
    frame
      .querySelector<HTMLElement>('[role="combobox"]')
      ?.dispatchEvent(
        new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' })
      )
  }
})

export const ownerDmChats = defineFixture({
  ...connected,
  interact: (frame) => {
    frame
      .querySelectorAll<HTMLElement>('[role="combobox"]')[1]
      ?.dispatchEvent(
        new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' })
      )
  }
})

export const ownerRecovery = defineFixture({
  ...connected,
  setup: () =>
    stubLarkHost(
      { ...APP_RECORD, botId: INVENTED_BOT.id, groupMsgStatus: 'active', wsState: 'connected' },
      true
    )
})

export const ownerRecoveryChecked = defineFixture({
  ...ownerRecovery,
  interact: (frame) => {
    frame.querySelector<HTMLElement>('[role="checkbox"]')?.click()
  }
})
