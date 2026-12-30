import React from 'react'
import { Plug } from 'lucide-react'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { botPluginCalls } from '@/lib/bot-connector-host-calls'
import { useConfirmationDialog } from '@/lib/confirmation/confirmation-dialog-context'
import type { Bot, BotPluginAccount } from '#shared/bot-types'
import { BotWhoCanAskInsetList } from '../access/BotWhoCanAskInsetList'
import { BotConnectorRow } from '../connectors/BotConnectorRow'
import type { BotConnectorTitle } from '../connectors/bot-connector-titles'
import { usePluginWhoCanAsk } from './use-plugin-who-can-ask'

/** An account of a chat app that a plugin connects. */
export function BotPluginChatCard({
  bot,
  account,
  title
}: {
  bot: Bot
  account: BotPluginAccount
  title: BotConnectorTitle
}): React.JSX.Element {
  const t = useTranslate()
  const confirm = useConfirmationDialog()
  const people = usePluginWhoCanAsk(bot, account)
  const { appName, id, name, pluginKey } = account
  const label = name ? `${appName} · ${name}` : appName
  const remove = async (): Promise<void> => {
    const confirmed = await confirm({
      title: t('bots.pluginChat.removeTitle', 'Remove {{app}}?', { app: label }),
      description: t(
        'bots.pluginChat.removeNote',
        'Its login is deleted, and nobody can ask {{name}} there any more. The plugin stays installed.',
        { name: bot.name }
      ),
      confirmLabel: t('bots.pluginChat.removeConfirm', 'Remove'),
      confirmVariant: 'destructive'
    })
    if (!confirmed) {
      return
    }
    const removed = await botPluginCalls(bot.hostId).disconnect({ botId: bot.id, accountId: id })
    if (!removed.ok) {
      toast.error(t('bots.pluginChat.removeFailed', 'Could not remove {{app}}.', { app: label }))
    }
  }
  return (
    <BotConnectorRow
      connector={{ id: 'plugin', Icon: Plug }}
      name={title}
      description={t('bots.pluginChat.through', 'Through the plugin {{plugin}}', {
        plugin: pluginKey
      })}
      status={null}
      bot={bot}
      howToAsk={name ?? appName}
      people={people}
      remove={
        bot.shareViewer
          ? undefined
          : {
              label: t('bots.pluginChat.removeAction', 'Remove {{app}}…', { app: label }),
              onSelect: () => void remove()
            }
      }
      body={<BotWhoCanAskInsetList bot={bot} service={people} />}
    />
  )
}
