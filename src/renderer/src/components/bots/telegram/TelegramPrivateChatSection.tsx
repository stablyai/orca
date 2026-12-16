import React from 'react'
import { toast } from 'sonner'
import { Switch } from '@/components/ui/switch'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { botTelegramCalls } from '@/lib/bot-connector-host-calls'
import { refreshBotTelegram } from '@/lib/bot-telegram-state'
import type { ConnectorTelegramSetSettingsInput } from '../../../../../shared/connector-bot-telegram-contract'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { useBotConnectorPaged } from '../bot-connector-page'
import { BotConnectorCaption } from '../bot-connector-people'
import { SettingsInsetGroup, SettingsInsetRow } from '../settings-view/BotSettingsRows'

export async function applyTelegramTopicSettings(params: {
  hostId: ExecutionHostId
  telegramBotId: string
  patch: Omit<ConnectorTelegramSetSettingsInput, 'telegramBotId'>
}): Promise<void> {
  const genericError = translate(
    'bots.telegram.card.updateSettingsFailed',
    'Could not update Telegram bot settings. You can change them in @BotFather instead.'
  )
  try {
    const res = await botTelegramCalls(params.hostId).setSettings({
      telegramBotId: params.telegramBotId,
      ...params.patch
    })
    if (!res.ok) {
      toast.error(genericError)
      return
    }
    if (res.value.status !== 'ok') {
      if (res.value.error === 'save_failed') {
        toast.error(
          translate(
            'bots.telegram.card.saveSettingsFailed',
            'Telegram updated the setting, but Orca could not save it locally. Use Refresh settings to sync.'
          )
        )
      } else if (res.value.error === 'not_connected') {
        toast.error(
          translate(
            'bots.telegram.card.settingsNotConnected',
            'This Telegram bot is no longer connected.'
          )
        )
        void refreshBotTelegram(params.hostId)
      } else {
        toast.error(genericError)
      }
      return
    }
    void refreshBotTelegram(params.hostId)
  } catch {
    toast.error(genericError)
  }
}

export function TelegramPrivateChatSection({
  handle,
  hasTopicsEnabled,
  hasTopicSidebar,
  canEditSettings,
  busy,
  savingSetting,
  onUpdate
}: {
  handle: string
  hasTopicsEnabled: boolean
  hasTopicSidebar: boolean
  canEditSettings: boolean
  busy: boolean
  savingSetting: 'topics' | 'sidebar' | null
  onUpdate: (
    patch: Omit<ConnectorTelegramSetSettingsInput, 'telegramBotId'>,
    which: 'topics' | 'sidebar'
  ) => void
}): React.JSX.Element {
  const t = useTranslate()
  const paged = useBotConnectorPaged()
  const lockControls = busy || savingSetting !== null || !canEditSettings

  return (
    <div className={paged ? 'mt-3.5' : 'mt-3'}>
      <BotConnectorCaption title={t('bots.telegram.card.privateChat', 'Private chat')} />
      <SettingsInsetGroup className={paged ? '*:border *:border-border *:bg-card' : undefined}>
        <SettingsInsetRow
          title={t('bots.telegram.card.privateTopics', 'Private chat topics')}
          detail={t(
            'bots.telegram.card.privateTopicsDetail',
            'Separate 1:1 chats with {{handle}} into topic threads in Telegram.',
            { handle }
          )}
          wrapDetail
          end={
            <Switch
              size="compact"
              checked={hasTopicsEnabled}
              pending={savingSetting === 'topics' ? 'saving' : undefined}
              disabled={lockControls}
              aria-label={t('bots.telegram.card.privateTopics', 'Private chat topics')}
              onCheckedChange={(checked) => onUpdate({ hasTopicsEnabled: checked }, 'topics')}
            />
          }
        />
        <SettingsInsetRow
          title={t('bots.telegram.card.topicSidebar', 'Topic sidebar')}
          detail={t(
            'bots.telegram.card.topicSidebarDetail',
            'Show private chat topics in a sidebar in Telegram.'
          )}
          wrapDetail
          muted={!hasTopicsEnabled && !hasTopicSidebar}
          end={
            <Switch
              size="compact"
              checked={hasTopicSidebar}
              pending={savingSetting === 'sidebar' ? 'saving' : undefined}
              disabled={lockControls || (!hasTopicsEnabled && !hasTopicSidebar)}
              aria-label={t('bots.telegram.card.topicSidebar', 'Topic sidebar')}
              onCheckedChange={(checked) => onUpdate({ hasTopicSidebar: checked }, 'sidebar')}
            />
          }
        />
      </SettingsInsetGroup>
    </div>
  )
}
