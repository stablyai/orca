import { useState } from 'react'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { ConfirmationDialogProvider } from '../../dismiss/confirmation/confirmation-dialog'
import { PortalContainerContext } from '../../ui/portal-container-context'
import { base } from '../connectors/bot-connectors-host-fixture'
import { BotTelegramSetupDialog } from './BotTelegramSetupDialog'
import type { TelegramSetupStep } from './telegram-setup-step'

const BOT = { ...base, id: 'bot-scout', name: 'Scout' }
const PAIRING = {
  pairingId: 'pair-fixture-1',
  suggestedUsername: 'scout_a8f29c10fe_bot',
  deepLink: 'https://t.me/newbot/OrcaSetupBot/scout_a8f29c10fe_bot?name=Scout',
  expiresAt: Date.now() + 580_000
}
const CONNECTED = {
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
  pollState: 'connected' as const
}

// No host answers in a fixture: every poll says "still waiting", so the QR previews stay live.
function stubPendingPoll(expiresAt: number): void {
  const runtime: unknown = window.api.runtime
  Reflect.set(window.api, 'runtime', {
    ...(typeof runtime === 'object' ? runtime : {}),
    call: async ({ method }: { method: string }) =>
      method === 'bots.telegram.pollPairing'
        ? { ok: true, result: { ok: true, value: { status: 'pending', expiresAt } } }
        : { ok: false, error: { code: 'runtime_error', message: method } }
  })
}

function Stage({ step, height }: { step: TelegramSetupStep; height: number }) {
  const [box, setBox] = useState<HTMLElement | null>(null)
  if (step.kind === 'qr' && step.pairing) {
    stubPendingPoll(step.pairing.expiresAt)
  }
  return (
    <div
      ref={setBox}
      className="relative translate-x-0 bg-background"
      style={{ width: 520, height }}
    >
      {box ? (
        <PortalContainerContext.Provider value={box}>
          <ConfirmationDialogProvider>
            <BotTelegramSetupDialog bot={BOT} open onOpenChange={() => {}} initialStep={step} />
          </ConfirmationDialogProvider>
        </PortalContainerContext.Provider>
      ) : null}
    </div>
  )
}

export const qr = defineFixture({
  width: 520,
  render: () => (
    <Stage height={430} step={{ kind: 'qr', pairing: PAIRING, expired: false, error: null }} />
  )
})
export const qrSoon = defineFixture({
  width: 520,
  render: () => (
    <Stage
      height={430}
      step={{
        kind: 'qr',
        pairing: { ...PAIRING, expiresAt: Date.now() + 102_000 },
        expired: false,
        error: null
      }}
    />
  )
})
export const qrExpired = defineFixture({
  width: 520,
  render: () => (
    <Stage height={430} step={{ kind: 'qr', pairing: PAIRING, expired: true, error: null }} />
  )
})
export const token = defineFixture({
  width: 520,
  render: () => <Stage height={300} step={{ kind: 'token', error: null }} />
})
export const tokenRejected = defineFixture({
  width: 520,
  render: () => <Stage height={320} step={{ kind: 'token', error: 'unauthorized' }} />
})
export const tokenInUse = defineFixture({
  width: 520,
  render: () => <Stage height={340} step={{ kind: 'token', error: 'conflict' }} />
})
export const claim = defineFixture({
  width: 520,
  render: () => (
    <Stage
      height={340}
      step={{
        kind: 'claim',
        bot: { ...CONNECTED, ownerTelegramUserId: undefined },
        code: 'pair 482913',
        error: null
      }}
    />
  )
})
export const connected = defineFixture({
  width: 520,
  render: () => <Stage height={290} step={{ kind: 'connected', bot: CONNECTED, error: null }} />
})
export const connectedPrivacyOff = defineFixture({
  width: 520,
  render: () => (
    <Stage
      height={240}
      step={{
        kind: 'connected',
        bot: { ...CONNECTED, canReadAllGroupMessages: true },
        error: null
      }}
    />
  )
})
