import { useState } from 'react'
import { publishBots, setBotHostListing, stampBotHost } from '@/lib/bot-catalog-snapshot'
import { useAppStore } from '@/store'
import type { Bot } from '#shared/bot-types'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { ConfirmationDialogProvider } from '../../dismiss/confirmation/confirmation-dialog'
import { PortalContainerContext } from '../../ui/portal-container-context'
import { base, clickWhenShown } from '../connectors/bot-connectors-host-fixture'
import { BotLarkSetupDialog } from './BotLarkSetupDialog'
import type { LarkSetupStep } from './lark-setup-step'

const BOT: Bot = { ...base, id: 'bot-scout', name: "Maya's agent" }
const MAC_STUDIO_ENV_ID = 'env-mac-studio'
const MAC_STUDIO_HOST = toRuntimeExecutionHostId(MAC_STUDIO_ENV_ID)
const MAC_STUDIO_BOT: Bot = stampBotHost(MAC_STUDIO_HOST, {
  ...BOT,
  id: 'bot-scout-studio'
})
const APP = {
  appId: 'cli_a1b2c3d4e5f60001',
  region: 'feishu' as const,
  botId: 'bot-scout',
  botName: 'LarkScout',
  tenantName: 'Northstar Labs',
  ownerOpenId: 'ou_owner_maya',
  ownerName: 'Maya Lin',
  groupMsgStatus: 'active' as const,
  wsState: 'connected' as const
}
const makeSession = () => ({
  sessionId: 'sess-fixture-1',
  verificationUriComplete: 'https://accounts.feishu.cn/oauth/v1/app/registration?code=DEMO01',
  intervalSec: 5,
  expiresAt: Date.now() + 582_000,
  expiresInSec: 582,
  region: 'feishu' as const
})

function Stage({ step, height, bot = BOT }: { step: LarkSetupStep; height: number; bot?: Bot }) {
  const [box, setBox] = useState<HTMLElement | null>(null)
  const noop = () => {}
  return (
    <div
      ref={setBox}
      className="relative translate-x-0 bg-background"
      style={{ width: 560, height }}
    >
      {box ? (
        <PortalContainerContext.Provider value={box}>
          <ConfirmationDialogProvider>
            <BotLarkSetupDialog bot={bot} open onOpenChange={noop} initialStep={step} />
          </ConfirmationDialogProvider>
        </PortalContainerContext.Provider>
      ) : null}
    </div>
  )
}

async function submitManual(frame: HTMLElement): Promise<void> {
  const setInput = (selector: string, value: string) => {
    const field = frame.querySelector<HTMLInputElement>(selector)
    if (!field) {
      throw new Error(`Missing input ${selector}`)
    }
    Reflect.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(field, value)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  }
  setInput('#lark-app-id', APP.appId)
  setInput('#lark-app-secret', 'sec_demo_secret_1234')
  await new Promise((resolve) => setTimeout(resolve, 30))
  const connect = frame.querySelector<HTMLButtonElement>('button[type="submit"]')
  if (!connect || connect.disabled) {
    throw new Error('Connect button must be enabled after filling credentials')
  }
  connect.click()
  await new Promise((resolve) => setTimeout(resolve, 30))
}

async function fillAndConnectManual(frame: HTMLElement): Promise<void> {
  await submitManual(frame)
  if (
    !frame.querySelector('[role="alert"]') ||
    frame.querySelector('#lark-app-id')?.getAttribute('aria-invalid') !== 'true'
  ) {
    throw new Error('Duplicate App ID must show alert and mark App ID invalid')
  }
}

function stubInvalidEndpointSetting(): void {
  publishBots([BOT], undefined, LOCAL_EXECUTION_HOST_ID)
  publishBots([], undefined, MAC_STUDIO_HOST)
  Reflect.set(window.api, 'runtime', {
    ...window.api.runtime,
    call: async () => ({
      ok: true,
      result: {
        ok: false,
        error: 'invalid_endpoint_setting',
        detail: 'Invalid ORCA_LARK_API_BASE_URL: value must not be empty or whitespace-only.'
      }
    })
  })
}

function seedCrossHostDuplicate(holderHostId: ExecutionHostId): () => void {
  return () => {
    useAppStore.setState({
      runtimeEnvironments: [
        {
          id: MAC_STUDIO_ENV_ID,
          name: 'Mac Studio',
          createdAt: 1_700_000_000_000,
          updatedAt: 1_700_000_000_000,
          lastUsedAt: null,
          runtimeId: null,
          preferredEndpointId: 'ep-mac-studio',
          endpoints: []
        }
      ]
    })
    setBotHostListing(
      {
        hosts: [
          { hostId: LOCAL_EXECUTION_HOST_ID, state: 'live' },
          { hostId: MAC_STUDIO_HOST, state: 'live' }
        ],
        updateNeeded: []
      },
      undefined,
      true
    )
    const linked = { appId: APP.appId, region: 'feishu' as const }
    publishBots(
      holderHostId === LOCAL_EXECUTION_HOST_ID ? [{ ...BOT, larkApps: [linked] }] : [BOT],
      undefined,
      LOCAL_EXECUTION_HOST_ID
    )
    publishBots(
      holderHostId === MAC_STUDIO_HOST
        ? [{ ...MAC_STUDIO_BOT, larkApps: [linked] }]
        : [MAC_STUDIO_BOT],
      undefined,
      MAC_STUDIO_HOST
    )
  }
}

export const regionFeishu = defineFixture({
  width: 560,
  render: () => <Stage height={320} step={{ kind: 'region', region: 'feishu', error: null }} />
})
export const regionLark = defineFixture({
  width: 560,
  render: () => <Stage height={320} step={{ kind: 'region', region: 'lark', error: null }} />
})
export const regionLarkOlderPairedServer = defineFixture({
  width: 560,
  setup: seedCrossHostDuplicate(MAC_STUDIO_HOST),
  render: () => (
    <Stage
      height={320}
      bot={MAC_STUDIO_BOT}
      step={{ kind: 'region', region: 'lark', error: null }}
    />
  )
})
export const qr = defineFixture({
  width: 560,
  render: () => (
    <Stage
      height={440}
      step={{ kind: 'qr', region: 'feishu', session: makeSession(), expired: false, error: null }}
    />
  )
})
export const qrExpired = defineFixture({
  width: 560,
  render: () => (
    <Stage
      height={440}
      step={{ kind: 'qr', region: 'feishu', session: makeSession(), expired: true, error: null }}
    />
  )
})
export const qrDenied = defineFixture({
  width: 560,
  render: () => (
    <Stage
      height={440}
      step={{
        kind: 'qr',
        region: 'feishu',
        session: makeSession(),
        expired: false,
        error: 'denied'
      }}
    />
  )
})
export const connected = defineFixture({
  width: 560,
  render: () => (
    <Stage height={470} step={{ kind: 'connected', region: 'feishu', app: APP, error: null }} />
  )
})
export const connectedManual = defineFixture({
  width: 560,
  render: () => (
    <Stage
      height={440}
      step={{
        kind: 'connected',
        region: 'lark',
        app: {
          ...APP,
          region: 'lark',
          ownerName: undefined,
          tenantName: undefined
        },
        error: null
      }}
    />
  )
})
export const manualDuplicatePairedServer = defineFixture({
  width: 560,
  setup: seedCrossHostDuplicate(MAC_STUDIO_HOST),
  interact: fillAndConnectManual,
  render: () => <Stage height={660} step={{ kind: 'manual', region: 'feishu', error: null }} />
})
export const manualOlderPairedServer = defineFixture({
  width: 560,
  setup: seedCrossHostDuplicate(LOCAL_EXECUTION_HOST_ID),
  interact: async () =>
    clickWhenShown((button) => button.textContent?.startsWith('Advanced') ?? false),
  render: () => (
    <Stage
      height={660}
      bot={MAC_STUDIO_BOT}
      step={{ kind: 'manual', region: 'feishu', error: null }}
    />
  )
})
export const manualDuplicateLocal = defineFixture({
  width: 560,
  setup: seedCrossHostDuplicate(LOCAL_EXECUTION_HOST_ID),
  interact: fillAndConnectManual,
  render: () => (
    <Stage
      height={660}
      bot={MAC_STUDIO_BOT}
      step={{ kind: 'manual', region: 'feishu', error: null }}
    />
  )
})
export const manualInvalidEndpointSetting = defineFixture({
  width: 560,
  setup: stubInvalidEndpointSetting,
  interact: submitManual,
  render: () => <Stage height={660} step={{ kind: 'manual', region: 'feishu', error: null }} />
})
export const qrInvalidEndpointSetting = defineFixture({
  width: 560,
  setup: stubInvalidEndpointSetting,
  interact: async () =>
    clickWhenShown((button) => button.textContent?.startsWith('Show QR code') ?? false),
  render: () => <Stage height={440} step={{ kind: 'region', region: 'feishu', error: null }} />
})
