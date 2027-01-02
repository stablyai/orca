import React from 'react'
import { toast } from 'sonner'
import { Switch } from '@/components/ui/switch'
import { useTranslate } from '@/i18n/use-translate'
import { isLarkTopicMentionSaving, updateBot, useLarkTopicMentionSaving } from '@/lib/bot-catalog'
import { useBotHostHas } from '@/lib/bot-host-status'
import { useBotConnectorPaged } from '@/lib/bots/settings/bot-connector-page'
import type { Bot, BotLarkApp } from '#shared/bot-types'
import { BOTS_LARK_TOPIC_MENTION_RUNTIME_CAPABILITY } from '#shared/bot-runtime-capabilities'
import { BotConnectorCaption } from '../connectors/bot-connector-people'
import { botErrorMessage } from '../core/bot-presentation'
import { SettingsInsetGroup, SettingsInsetRow } from '../settings-view/BotSettingsRows'

/** Owner-only toggle requiring a structured @mention on every group-topic follow-up. */
export function LarkTopicMentionSetting({
  bot,
  app,
  appName
}: {
  bot: Bot
  app: BotLarkApp
  appName: string
}): React.JSX.Element | null {
  const t = useTranslate()
  const paged = useBotConnectorPaged()
  const hostSupports = useBotHostHas(bot.hostId, BOTS_LARK_TOPIC_MENTION_RUNTIME_CAPABILITY)
  const saving = useLarkTopicMentionSaving(bot, app.appId)
  if (bot.shareViewer || !hostSupports) {
    return null
  }
  const checked = app.requireMentionInGroupTopics === true
  const title = t('bots.lark.connection.requireTopicMentionTitle', 'Require @mention in topics')
  const detail = t(
    'bots.lark.connection.requireTopicMentionDetail',
    'Keep reading group messages, but only respond in group topics when a message mentions @{{name}}. Applies to group topic replies only; direct messages and main group chat replies keep existing behavior.',
    { name: appName }
  )

  const handleToggle = async (next: boolean): Promise<void> => {
    if (saving || isLarkTopicMentionSaving(bot, app.appId)) {
      return
    }
    try {
      await updateBot(bot, {
        larkTopicMention: { appId: app.appId, requireMentionInGroupTopics: next }
      })
    } catch (error: unknown) {
      toast.error(botErrorMessage(error))
    }
  }

  return (
    <div className="mt-3.5">
      <BotConnectorCaption title={t('bots.lark.connection.groupTopicsHeading', 'Group topics')} />
      <SettingsInsetGroup className={paged ? '*:border *:border-border *:bg-card' : undefined}>
        <SettingsInsetRow
          title={title}
          detail={detail}
          wrapDetail
          end={
            <Switch
              size="compact"
              className="after:absolute after:-inset-2"
              aria-label={title}
              checked={checked}
              disabled={saving}
              onCheckedChange={(next) => void handleToggle(next)}
            />
          }
        />
      </SettingsInsetGroup>
    </div>
  )
}
