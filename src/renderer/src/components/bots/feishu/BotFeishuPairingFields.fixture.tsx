import { Dialog, DialogTitle } from '@/components/ui/dialog'
import { i18n, loadRendererUiLanguage } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import type { Bot } from '../../../../../shared/bot-types'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { BotAppBrandLogo } from '../apps/BotAppBrandLogo'
import { BotFeishuPairingFields } from './BotFeishuPairingFields'
import { feishuSetupStatus } from './feishu-setup-status'

const APP_ID = 'cli_0123456789abcdef'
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

function Surface(): React.JSX.Element {
  const t = useTranslate()
  return (
    <Dialog open>
      <div className="relative flex w-full flex-col gap-4 overflow-hidden rounded-lg border border-floating-border bg-dialog-surface p-6 text-foreground shadow-[0_20px_60px_rgba(0,0,0,0.28)]">
        <div className="flex items-center gap-2">
          <BotAppBrandLogo app={{ id: 'feishu-local' }} />
          <DialogTitle>Feishu on this host</DialogTitle>
        </div>
        <p className="text-sm text-muted-foreground" role="status">
          {feishuSetupStatus(t, 'awaiting-pair', { sdk: true, off: true, groupEnabled: false })}
        </p>
        <BotFeishuPairingFields
          bot={bot}
          appId={APP_ID}
          sourceOwner={{ kind: 'local' }}
          onError={noop}
        />
      </div>
    </Dialog>
  )
}

export const awaitingPair = defineFixture({
  width: 560,
  setup: () => {
    useAppStore.setState((state) => ({
      settings: state.settings && { ...state.settings, uiLanguage: 'en' }
    }))
  },
  interact: async () => {
    await i18n.changeLanguage(await loadRendererUiLanguage('en'))
  },
  render: () => <Surface />
})
