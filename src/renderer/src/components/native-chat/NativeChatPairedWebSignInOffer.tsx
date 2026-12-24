import { useEffect } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { refreshBotHost } from '@/lib/bot-host-refresh'
import type { Bot } from '../../../../shared/bot-types'
import {
  CONNECTOR_OFFER_NAMES,
  type ConnectorOffer
} from '../../../../shared/bots/bot-connector-offer'

/** How the paired server signs in, for an offer this web window can't sign in itself. */
export function NativeChatPairedWebSignInOffer({
  bot,
  source,
  server,
  command
}: {
  bot: Bot
  source: ConnectorOffer['source']
  server: string
  command: string
}): React.JSX.Element {
  const t = useTranslate()
  const { hostId } = bot
  useEffect(() => {
    // The last bots list may predate a sign-in just made on the server; a fresh one replaces this line.
    void refreshBotHost(hostId)
  }, [hostId])
  return (
    <p className="text-sm text-chat-foreground-faint">
      {source === 'webhook'
        ? t(
            'bots.cloudSignIn.webhooksPairedWebChat',
            'Webhooks need Orca sign-in. On {{host}}, run `{{command}}`, then tell {{bot}}.',
            { host: server, command, bot: bot.name }
          )
        : t(
            'bots.cloudSignIn.eventsPairedWebChat',
            '{{source}} events need Orca sign-in. On {{host}}, run `{{command}}`, then tell {{bot}}.',
            { source: CONNECTOR_OFFER_NAMES[source], host: server, command, bot: bot.name }
          )}
    </p>
  )
}
