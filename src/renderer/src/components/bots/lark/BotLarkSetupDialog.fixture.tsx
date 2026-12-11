import { useState } from 'react'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { ConfirmationDialogProvider } from '../../dismiss/confirmation/confirmation-dialog'
import { PortalContainerContext } from '../../ui/portal-container-context'
import { base } from '../bot-connectors-host-fixture'
import { BotLarkSetupDialog } from './BotLarkSetupDialog'
import type { LarkSetupStep } from './lark-setup-step'

const BOT = { ...base, id: 'bot-scout', name: 'Scout' }
const APP = {
  appId: 'cli_a1b2c3d4e5f60001',
  region: 'feishu' as const,
  botId: 'bot-scout',
  botName: 'Scout',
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

export const qr = defineFixture({
  width: 560,
  render: () => (
    <Stage
      height={580}
      step={{ kind: 'qr', region: 'feishu', session: makeSession(), expired: false, error: null }}
    />
  )
})
export const connected = defineFixture({
  width: 560,
  render: () => (
    <Stage height={470} step={{ kind: 'connected', region: 'feishu', app: APP, error: null }} />
  )
})
