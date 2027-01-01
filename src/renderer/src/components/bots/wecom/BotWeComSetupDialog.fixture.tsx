import { useState } from 'react'
import type { Bot } from '#shared/bot-types'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { ConfirmationDialogProvider } from '../../dismiss/confirmation/confirmation-dialog'
import { PortalContainerContext } from '../../ui/portal-container-context'
import { base } from '../connectors/bot-connectors-host-fixture'
import { BotWeComSetupDialog } from './BotWeComSetupDialog'

const BOT: Bot = { ...base, id: 'bot-wecom-scout', name: 'Scout' }

type InitialStep =
  | { kind: 'credentials' }
  | { kind: 'claim'; botWid: string; code: string; startedAt: number }
  | { kind: 'done' }

function Stage({ height, initialStep }: { height: number; initialStep?: InitialStep }) {
  const [box, setBox] = useState<HTMLElement | null>(null)
  const noop = () => {}
  return (
    <div
      ref={setBox}
      className="relative translate-x-0 bg-background"
      style={{ width: 520, height }}
    >
      {box ? (
        <PortalContainerContext.Provider value={box}>
          <ConfirmationDialogProvider>
            <BotWeComSetupDialog bot={BOT} open onOpenChange={noop} initialStep={initialStep} />
          </ConfirmationDialogProvider>
        </PortalContainerContext.Provider>
      ) : null}
    </div>
  )
}

function stubConnectResult(result: unknown): void {
  Reflect.set(window.api, 'runtime', {
    ...window.api.runtime,
    call: async (args: { method: string }) => {
      if (args.method === 'bots.wecom.connect') {
        return { ok: true, result }
      }
      if (args.method === 'bots.wecom.claimState') {
        return {
          ok: true,
          result: { ok: true, value: { status: 'pending', code: '882314', bot: {} } }
        }
      }
      return { ok: true, result: { bots: [] } }
    }
  })
}

async function submitCredentials(frame: HTMLElement, fill: boolean): Promise<void> {
  if (fill) {
    const setInput = (selector: string, value: string) => {
      const field = frame.querySelector<HTMLInputElement>(selector)
      if (!field) {
        throw new Error(`Missing input ${selector}`)
      }
      Reflect.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(field, value)
      field.dispatchEvent(new Event('input', { bubbles: true }))
    }
    setInput('#wecom-bot-id', 'wb_demo_00000001')
    setInput('#wecom-secret', 'demo_secret_not_real_1234')
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 30)
    })
  }
  const submit = frame.querySelector<HTMLButtonElement>('button[type="submit"]')
  if (!submit) {
    throw new Error('Missing Connect submit button')
  }
  submit.click()
  await new Promise<void>((resolve) => {
    setTimeout(resolve, 80)
  })
}

export const credentials = defineFixture({
  width: 520,
  render: () => <Stage height={560} />
})

export const authError = defineFixture({
  width: 520,
  setup: () =>
    stubConnectResult({
      ok: true,
      value: { status: 'auth_error', error: 'wecom_credentials_rejected' }
    }),
  interact: (frame) => submitCredentials(frame, true),
  render: () => <Stage height={620} />
})

export const missingFields = defineFixture({
  width: 520,
  interact: (frame) => submitCredentials(frame, false),
  render: () => <Stage height={600} />
})

export const claimPairing = defineFixture({
  width: 520,
  setup: () =>
    stubConnectResult({
      ok: true,
      value: {
        status: 'pending_claim',
        code: '882314',
        bot: {
          wecomBotId: 'wb_demo_00000001',
          botId: BOT.id,
          connectionState: 'connected'
        }
      }
    }),
  interact: (frame) => submitCredentials(frame, true),
  render: () => <Stage height={420} />
})

export const claimPolledDone = defineFixture({
  width: 520,
  setup: () => {
    stubConnectResult({
      ok: true,
      value: {
        status: 'pending_claim',
        code: '882314',
        bot: {
          wecomBotId: 'wb_demo_00000001',
          botId: BOT.id,
          connectionState: 'connected'
        }
      }
    })
    const inner = window.api.runtime.call
    Reflect.set(window.api, 'runtime', {
      ...window.api.runtime,
      call: async (args: { method: string; params?: unknown }) => {
        if (args.method === 'bots.wecom.claimState') {
          return {
            ok: true,
            result: {
              ok: true,
              value: {
                status: 'claimed',
                bot: {
                  wecomBotId: 'wb_demo_00000001',
                  botId: BOT.id,
                  connectionState: 'connected',
                  ownerWeComUserId: 'demo_owner'
                }
              }
            }
          }
        }
        return inner(args)
      }
    })
  },
  interact: async (frame) => {
    await submitCredentials(frame, true)
    const deadline = Date.now() + 6_000
    while (Date.now() < deadline) {
      const buttons = Array.from(frame.querySelectorAll('button'))
      if (
        buttons.some(
          (button) => button.textContent?.trim() === 'Done' || button.textContent?.trim() === '完成'
        )
      ) {
        return
      }
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 250)
      })
    }
    throw new Error('Pairing poll did not reach the Done step')
  },
  render: () => <Stage height={360} />
})

export const claimInitial = defineFixture({
  width: 520,
  render: () => (
    <Stage
      height={420}
      initialStep={{
        kind: 'claim',
        botWid: 'wb_demo_00000001',
        code: '882314',
        startedAt: Date.now() + 60_000
      }}
    />
  )
})
