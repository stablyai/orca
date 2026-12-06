import type { ReactNode } from 'react'
import { Dialog, DialogTitle } from '@/components/ui/dialog'
import { i18n, loadRendererUiLanguage } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import type { Bot } from '../../../../../shared/bot-types'
import type { FeishuLocalState } from '../../../../../shared/bots/feishu-local'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { BotAppBrandLogo } from '../apps/BotAppBrandLogo'
import { BotFeishuConnectScreen } from './BotFeishuConnectScreen'
import { BotFeishuDetailsScreen } from './BotFeishuDetailsScreen'

const APP_ID = 'cli_0123456789abcdef'
const AUTH_URL = 'https://accounts.feishu.cn/open-apis/authen/v1/qr?code=EXAMPLE'
const noop = (): void => {}

const bot: Bot = {
  id: 'field-notes',
  name: 'Field Notes',
  hostId: 'local',
  folder: 'field-notes',
  folderWorkspaceId: 'fw-field-notes',
  agent: 'pi',
  avatar: null,
  paused: false,
  permissionMode: 'ask',
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  chatSessionId: null,
  linear: null,
  github: null,
  createdAt: 1,
  updatedAt: 1
}

const OFF: FeishuLocalState = { status: 'off', qrAvailable: true }

function stubRuntime(results: Record<string, unknown>): void {
  const runtime = window.api.runtime
  const fallback = runtime.call
  Reflect.set(window.api, 'runtime', {
    ...runtime,
    call: async (request: Parameters<typeof fallback>[0]) =>
      request.method in results
        ? { ok: true, result: results[request.method] }
        : { ok: false, error: { code: 'runtime_error', message: request.method } }
  })
}

function Surface({
  title,
  scale = 1,
  children
}: {
  title: string
  scale?: number
  children: ReactNode
}): React.JSX.Element {
  return (
    <Dialog open>
      <div
        className="relative flex w-full flex-col gap-4 overflow-hidden rounded-lg border border-floating-border bg-dialog-surface p-6 text-foreground shadow-[0_20px_60px_rgba(0,0,0,0.28)]"
        style={scale === 1 ? undefined : { zoom: scale }}
      >
        <div className="flex items-center gap-2">
          <BotAppBrandLogo app={{ id: 'feishu-local' }} />
          <DialogTitle>{title}</DialogTitle>
        </div>
        {children}
      </div>
    </Dialog>
  )
}

function connectScene(options: {
  interact?: (frame: HTMLElement) => Promise<void>
  results?: Record<string, unknown>
}) {
  return defineFixture({
    width: 560,
    setup: () => {
      useAppStore.setState((state) => ({
        settings: state.settings && { ...state.settings, uiLanguage: 'en' }
      }))
      stubRuntime({
        'bots.feishuLocal.profiles': ['personal-feishu'],
        'bots.feishuLocal.qrBegin': {
          ok: true,
          sessionId: 'session-fixture',
          authUrl: AUTH_URL,
          expireIn: 600
        },
        ...options.results
      })
    },
    interact: async (frame) => {
      await i18n.changeLanguage(await loadRendererUiLanguage('en'))
      await options.interact?.(frame)
    },
    render: () => (
      <Surface title="Configure Feishu messages">
        <BotFeishuConnectScreen bot={bot} state={OFF} onError={noop} />
      </Surface>
    )
  })
}

function clickRadio(frame: HTMLElement, text: string): void {
  const radio = [...frame.querySelectorAll<HTMLElement>('[role="radio"]')].find((item) =>
    item.textContent?.includes(text)
  )
  if (!radio) {
    throw new Error(`Radio ${text} missing`)
  }
  radio.click()
}

export const qrConfirm = connectScene({
  interact: async () => {
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
})

export const qrReady = connectScene({
  interact: async (frame) => {
    frame.querySelector<HTMLElement>('#feishu-qr-accept')?.click()
    await new Promise((resolve) => setTimeout(resolve, 20))
    const show = [...frame.querySelectorAll<HTMLElement>('button')].find((button) =>
      button.textContent?.includes('Show QR code')
    )
    show?.click()
    await new Promise((resolve) => setTimeout(resolve, 300))
  }
})

export const manual = connectScene({
  interact: async (frame) => {
    clickRadio(frame, 'Manual setup')
  }
})

export const cli = connectScene({
  interact: async (frame) => {
    clickRadio(frame, 'Local CLI')
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
})

function detailsScene(
  state: FeishuLocalState,
  options: {
    interact?: (frame: HTMLElement) => Promise<void>
    scale?: number
  } = {}
) {
  return defineFixture({
    width: 720,
    setup: () => {
      useAppStore.setState((app) => ({
        settings: app.settings && { ...app.settings, uiLanguage: 'en' }
      }))
    },
    interact: async (frame) => {
      await i18n.changeLanguage(await loadRendererUiLanguage('en'))
      await options.interact?.(frame)
    },
    render: () => (
      <Surface title="Feishu on this host" scale={options.scale}>
        <BotFeishuDetailsScreen bot={bot} state={state} onError={noop} />
      </Surface>
    )
  })
}

export const details = detailsScene({
  status: 'listening',
  method: 'sdk',
  appId: APP_ID,
  dmAllowlist: ['ou_owner']
})

export const detailsGroup = detailsScene({
  status: 'listening',
  method: 'sdk',
  appId: APP_ID,
  dmAllowlist: ['ou_owner'],
  group: { chatIds: ['oc_team'], senders: [] },
  lastRefused: { kind: 'group-sender', id: 'ou_guest', at: 1_700_000_000_000 }
})

export const pairingCode = detailsScene({
  status: 'pairing',
  method: 'sdk',
  appId: APP_ID,
  dmAllowlist: ['ou_owner'],
  pairingText: '482913'
})

export const awaitingPair = detailsScene({
  status: 'awaiting-pair',
  method: 'sdk',
  appId: APP_ID,
  dmAllowlist: [],
  pairingText: '482913'
})

export const disconnectConfirm = detailsScene(
  {
    status: 'listening',
    method: 'sdk',
    appId: APP_ID,
    dmAllowlist: ['ou_owner']
  },
  {
    scale: 0.78,
    interact: async (frame) => {
      await new Promise((resolve) => setTimeout(resolve, 100))
      clickButton(frame, 'Disconnect Feishu')
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
  }
)

function clickButton(frame: HTMLElement, text: string): void {
  const button = [...frame.querySelectorAll<HTMLElement>('button')].find((item) =>
    item.textContent?.includes(text)
  )
  if (!button) {
    throw new Error(`Button ${text} missing`)
  }
  button.click()
}
