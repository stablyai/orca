import { useState } from 'react'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { ConfirmationDialogProvider } from '../../dismiss/confirmation/confirmation-dialog'
import { PortalContainerContext } from '../../ui/portal-container-context'
import { base } from '../bot-connectors-host-fixture'
import { BotLarkSetupDialog } from './BotLarkSetupDialog'
import type { LarkSetupStep } from './lark-setup-step'

const BOT = { ...base, id: 'bot-scout', name: "Maya's agent" }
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

function Stage({ step, height }: { step: LarkSetupStep; height: number }) {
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
            <BotLarkSetupDialog bot={BOT} open onOpenChange={noop} initialStep={step} />
          </ConfirmationDialogProvider>
        </PortalContainerContext.Provider>
      ) : null}
    </div>
  )
}

export const regionFeishu = defineFixture({
  width: 560,
  render: () => (
    <Stage
      height={320}
      step={{ kind: 'region', region: 'feishu', groupMode: 'mention_only', error: null }}
    />
  )
})
export const regionLark = defineFixture({
  width: 560,
  render: () => (
    <Stage
      height={320}
      step={{ kind: 'region', region: 'lark', groupMode: 'all_group_messages', error: null }}
    />
  )
})
export const qr = defineFixture({
  width: 560,
  render: () => (
    <Stage
      height={440}
      step={{
        kind: 'qr',
        region: 'feishu',
        groupMode: 'mention_only',
        session: makeSession(),
        expired: false,
        error: null
      }}
    />
  )
})
export const qrExpired = defineFixture({
  width: 560,
  render: () => (
    <Stage
      height={440}
      step={{
        kind: 'qr',
        region: 'feishu',
        groupMode: 'mention_only',
        session: makeSession(),
        expired: true,
        error: null
      }}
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
        groupMode: 'mention_only',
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
export const pendingMentionOnly = defineFixture({
  width: 560,
  render: () => (
    <Stage
      height={420}
      step={{
        kind: 'pending-admin',
        region: 'feishu',
        app: {
          ...APP,
          groupMode: 'mention_only',
          groupMsgStatus: 'not_requested',
          activationPending: true
        },
        error: null
      }}
    />
  )
})
export const pendingGroupRead = defineFixture({
  width: 560,
  render: () => (
    <Stage
      height={420}
      step={{
        kind: 'pending-admin',
        region: 'feishu',
        app: { ...APP, groupMode: 'all_group_messages', groupMsgStatus: 'pending_admin' },
        error: null
      }}
    />
  )
})
