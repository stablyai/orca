import React from 'react'
import { Switch } from '@/components/ui/switch'
import { useTranslate } from '@/i18n/use-translate'
import type { ConnectorTelegramSetSettingsInput } from '../../../../../shared/connector-bot-telegram-contract'
import { useBotConnectorPaged } from '../bot-connector-page'
import { BotConnectorCaption } from '../bot-connector-people'
import { SettingsInsetGroup, SettingsInsetRow } from '../settings-view/BotSettingsRows'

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
