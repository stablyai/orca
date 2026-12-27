import { defineFixture } from '../../../component-fixtures/component-fixture'
import { refreshBotLark } from '@/lib/bot-lark-state'
import { ConfirmationDialogProvider } from '../../dismiss/confirmation/confirmation-dialog'
import { base } from '../connectors/bot-connectors-host-fixture'
import type { Bot, BotLarkApp } from '#shared/bot-types'
import type { ConnectorLarkAppStatus } from '#shared/connector-bot-lark-contract'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import { BotLarkCard } from './BotLarkCard'

const EN_STORE = { settings: { ...getDefaultSettings('/tmp'), uiLanguage: 'en' as const } }
const ZH_STORE = { settings: { ...getDefaultSettings('/tmp'), uiLanguage: 'zh' as const } }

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
    { id: 'ou_priya', name: 'Priya Nair', source: 'lark', workspaceId: APP_RECORD.appId },
    {
      id: 'oc_grp_oncall',
      name: 'Release Oncall',
      source: 'lark',
      workspaceId: APP_RECORD.appId,
      kind: 'group'
    }
  ]
}

const INVENTED_BOT_WITH_REGEX: Bot = {
  ...INVENTED_BOT,
  larkGroupRegexTriggers: [
    {
      appId: APP_RECORD.appId,
      chatId: 'oc_grp_oncall',
      chatName: 'Release Oncall',
      enabled: true,
      pattern: '^(告警|故障|oncall\\b)'
    },
    {
      appId: APP_RECORD.appId,
      chatId: 'oc_grp_triage',
      chatName: 'QA Triage',
      enabled: false,
      pattern: 'P0|P1|严重故障'
    }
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
              ],
              groups: [
                { chatId: 'oc_grp_oncall', name: 'Release Oncall' },
                { chatId: 'oc_grp_triage', name: 'QA Triage' },
                { chatId: 'oc_grp_deploy', name: 'Deployments' }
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

export const regexTriggersDefaultOff = defineFixture({
  width: 480,
  store: EN_STORE,
  setup: () =>
    stubLarkHost({
      ...APP_RECORD,
      botId: INVENTED_BOT.id,
      groupMsgStatus: 'active',
      wsState: 'connected',
      lastInboundMessageAt: 1_700_000_000_000
    }),
  render: () => (
    <Frame>
      <BotLarkCard bot={INVENTED_BOT} app={APP_RECORD} defaultOpen />
    </Frame>
  )
})

export const regexTriggers = defineFixture({
  width: 480,
  store: EN_STORE,
  setup: () =>
    stubLarkHost({
      ...APP_RECORD,
      botId: INVENTED_BOT_WITH_REGEX.id,
      groupMsgStatus: 'active',
      wsState: 'connected',
      lastInboundMessageAt: 1_700_000_000_000
    }),
  render: () => (
    <Frame>
      <BotLarkCard bot={INVENTED_BOT_WITH_REGEX} app={APP_RECORD} defaultOpen />
    </Frame>
  )
})

export const regexTriggersZh = defineFixture({
  width: 480,
  store: ZH_STORE,
  setup: () =>
    stubLarkHost({
      ...APP_RECORD,
      botId: INVENTED_BOT_WITH_REGEX.id,
      groupMsgStatus: 'active',
      wsState: 'connected',
      lastInboundMessageAt: 1_700_000_000_000
    }),
  render: () => (
    <Frame>
      <BotLarkCard bot={INVENTED_BOT_WITH_REGEX} app={APP_RECORD} defaultOpen />
    </Frame>
  )
})

export const regexTriggersMissingPermission = defineFixture({
  width: 480,
  store: EN_STORE,
  setup: () =>
    stubLarkHost({
      ...APP_RECORD,
      botId: INVENTED_BOT_WITH_REGEX.id,
      groupMsgStatus: 'missing',
      wsState: 'connected'
    }),
  render: () => (
    <Frame>
      <BotLarkCard bot={INVENTED_BOT_WITH_REGEX} app={APP_RECORD} defaultOpen />
    </Frame>
  )
})

export const regexTriggersEditorError = defineFixture({
  width: 480,
  store: EN_STORE,
  setup: () =>
    stubLarkHost({
      ...APP_RECORD,
      botId: INVENTED_BOT_WITH_REGEX.id,
      groupMsgStatus: 'active',
      wsState: 'connected',
      lastInboundMessageAt: 1_700_000_000_000
    }),
  interact: async (frame) => {
    const editBtn = frame.querySelector<HTMLButtonElement>(
      '.group\\/regex button:not([role="switch"])'
    )
    editBtn?.click()
    await new Promise((r) => setTimeout(r, 50))
    const input = frame.querySelector<HTMLInputElement>('input')
    if (input) {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
      setter?.call(input, '(a+)+$')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    }
    await new Promise((r) => setTimeout(r, 50))
  },
  render: () => (
    <Frame>
      <BotLarkCard bot={INVENTED_BOT_WITH_REGEX} app={APP_RECORD} defaultOpen />
    </Frame>
  )
})

function stubLarkUpdate(onUpdate: () => Promise<unknown>): void {
  stubLarkHost({
    ...APP_RECORD,
    botId: INVENTED_BOT_WITH_REGEX.id,
    groupMsgStatus: 'active',
    wsState: 'connected',
    lastInboundMessageAt: 1_700_000_000_000
  })
  const prev = window.api.runtime.call
  Reflect.set(window.api, 'runtime', {
    ...window.api.runtime,
    call: async (args: { method: string; params?: unknown }) => {
      if (args.method === 'bots.list') {
        return { ok: true, result: { bots: [INVENTED_BOT_WITH_REGEX] } }
      }
      return args.method === 'bots.update' ? onUpdate() : prev(args)
    }
  })
}

export const regexTriggersStaleConflict = defineFixture({
  width: 480,
  store: EN_STORE,
  setup: () =>
    stubLarkUpdate(async () => ({
      ok: false,
      error: {
        code: 'invalid_argument',
        message: 'Invalid argument: lark_group_regex_rule_changed'
      }
    })),
  interact: async (frame) => {
    const buttons = frame.querySelectorAll<HTMLButtonElement>(
      '.group\\/regex button:not([role="switch"])'
    )
    buttons[1]?.click()
    await new Promise((r) => setTimeout(r, 80))
  },
  render: () => (
    <Frame>
      <BotLarkCard bot={INVENTED_BOT_WITH_REGEX} app={APP_RECORD} defaultOpen />
    </Frame>
  )
})

let releasePendingAddSave: (() => void) | null = null

export const regexTriggersAddConflict = defineFixture({
  width: 480,
  store: EN_STORE,
  setup: () => {
    releasePendingAddSave = null
    stubLarkUpdate(async () => {
      await new Promise<void>((resolve) => {
        releasePendingAddSave = resolve
      })
      return {
        ok: false,
        error: {
          code: 'invalid_argument',
          message: 'Invalid argument: lark_group_regex_rule_exists'
        }
      }
    })
  },
  interact: async (frame) => {
    const findBtn = (root: ParentNode, text: string) =>
      Array.from(root.querySelectorAll<HTMLButtonElement>('button')).find((b) =>
        b.textContent?.includes(text)
      )
    findBtn(frame, 'Add group trigger')?.click()
    await new Promise((r) => setTimeout(r, 80))
    findBtn(document, 'Deployments')?.click()
    await new Promise((r) => setTimeout(r, 60))
    const input = frame.querySelector<HTMLInputElement>('input')
    if (!input) {
      throw new Error('Expected regex pattern input to mount')
    }
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    setter?.call(input, '^deploy|发布')
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await new Promise((r) => setTimeout(r, 40))
    let leakedEscapes = 0
    const onEscape = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        leakedEscapes += 1
      }
    }
    document.addEventListener('keydown', onEscape, true)
    frame.addEventListener('keydown', onEscape, true)
    try {
      findBtn(frame, 'Save')?.click()
      await new Promise((r) => setTimeout(r, 40))
      for (const target of [document.body, frame]) {
        target.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
        )
      }
      if (leakedEscapes !== 0) {
        throw new Error(`Escape leaked during save (${leakedEscapes})`)
      }
      releasePendingAddSave?.()
      await new Promise((r) => setTimeout(r, 80))
    } finally {
      document.removeEventListener('keydown', onEscape, true)
      frame.removeEventListener('keydown', onEscape, true)
    }
    if (frame.querySelector<HTMLInputElement>('input')?.value !== '^deploy|发布') {
      throw new Error('Expected draft to be preserved after stale Add conflict')
    }
  },
  render: () => (
    <div data-settings-card="">
      <Frame>
        <BotLarkCard bot={INVENTED_BOT_WITH_REGEX} app={APP_RECORD} defaultOpen />
      </Frame>
    </div>
  )
})
