import type { ReactNode } from 'react'
import { Dialog, DialogTitle } from '@/components/ui/dialog'
import { i18n, loadRendererUiLanguage } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { BotAppBrandLogo } from '../apps/BotAppBrandLogo'
import { BotFeishuMethodPicker } from './BotFeishuConnectFields'
import { BotFeishuQrFields, type FeishuQrView } from './BotFeishuQrFields'

const AUTH_URL = 'https://accounts.feishu.cn/open-apis/authen/v1/qr?code=EXAMPLE'
const noop = (): void => {}

function Surface({ children }: { children: ReactNode }): React.JSX.Element {
  return (
    <Dialog open>
      <div className="relative flex w-full flex-col gap-4 overflow-hidden rounded-lg border border-floating-border bg-dialog-surface p-6 text-foreground shadow-[0_20px_60px_rgba(0,0,0,0.28)]">
        <div className="flex items-center gap-2">
          <BotAppBrandLogo app={{ id: 'feishu-local' }} />
          <DialogTitle>Feishu on this host</DialogTitle>
        </div>
        <BotFeishuMethodPicker method="qr" onMethod={noop} busy={false} />
        {children}
      </div>
    </Dialog>
  )
}

function qrScene(view: FeishuQrView) {
  return defineFixture({
    width: 560,
    setup: () => {
      useAppStore.setState((state) => ({
        settings: state.settings && { ...state.settings, uiLanguage: 'en' }
      }))
    },
    interact: async () => {
      await i18n.changeLanguage(await loadRendererUiLanguage('en'))
    },
    render: () => (
      <Surface>
        <BotFeishuQrFields
          view={view}
          disabled={false}
          onShow={noop}
          onOpen={noop}
          onOpenApp={noop}
          onCancel={noop}
          onRetry={noop}
        />
      </Surface>
    )
  })
}

export const idle = qrScene({ kind: 'idle' })

export const starting = qrScene({ kind: 'starting' })

export const waiting = qrScene({ kind: 'waiting', authUrl: AUTH_URL, expireIn: 600 })

export const replaced = qrScene({ kind: 'replaced' })

export const error = qrScene({ kind: 'error', error: 'tls' })

export const saveFailed = qrScene({
  kind: 'error',
  error: 'save-failed',
  appId: 'cli_0123456789abcdef'
})
