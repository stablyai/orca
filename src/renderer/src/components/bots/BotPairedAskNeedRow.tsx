import type { Bot } from '../../../../shared/bot-types'
import type { PairedServerAskCard } from '../../../../shared/rpc-contract/paired-server-asks-params'
import { openBotChat } from '@/lib/bot-catalog'
import { openBotSession } from './bot-session-open'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { WorktreeHostContextBadge } from '@/components/sidebar/workspace-card/host/WorktreeHostContextBadge'
import { NeedRow } from './BotNeedRow'

/** A paired server's prompt as Needs you names it; an older host's card names who asks. */
export function pairedAskTitle(t: Translate, bot: Bot, card: PairedServerAskCard): string {
  const server = card.serverName || t('bots.needs.pairedAskThisServer', 'this server')
  return card.kind === 'server_access'
    ? t(
        'bots.needs.pairedServerAccess',
        'Let agents on {{server}} message bots on this computer?',
        {
          server
        }
      )
    : t('bots.needs.pairedAsk', '{{from}} wants to message {{name}}', {
        from: card.from.sender?.bot?.name ?? card.from.sender?.name ?? card.from.label,
        name: bot.name
      })
}

export function PairedAskNeedRow({
  bot,
  card
}: {
  bot: Bot
  card: PairedServerAskCard
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <NeedRow
      kind="approval"
      title={pairedAskTitle(t, bot, card)}
      host={card.serverName ? <WorktreeHostContextBadge label={card.serverName} /> : null}
      detail={t('bots.row.permissionNeeded', 'Permission needed')}
      action={{
        label: t('bots.needs.open', 'Open'),
        // The prompt waits in the agent's Home chat, on whichever host runs it.
        onOpen: () => void openBotChat(bot).then((sessionId) => openBotSession(bot, sessionId))
      }}
    />
  )
}
