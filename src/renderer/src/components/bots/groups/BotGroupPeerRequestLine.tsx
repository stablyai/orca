import { useTranslate } from '@/i18n/use-translate'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import type { BotGroupMessage } from '../../../../../shared/bots/groups/bot-group'
import { botGroupPeerLine } from '../../../../../shared/bots/groups/bot-group-peer-line'

/** A bot-to-bot hand-off (who asked whom, or whose reply the asker read) or an outside program's post, between the owner's messages. */
export function BotGroupPeerRequestLine({
  message
}: {
  message: BotGroupMessage
}): React.JSX.Element | null {
  const t = useTranslate()
  useUiLanguageRevision()
  const line = botGroupPeerLine(message)
  if (!line) {
    return null
  }
  if (line.kind === 'external') {
    return (
      <section data-group-external-post className="space-y-1">
        <p className="text-xs text-chat-foreground-faint">
          {t('bots.groups.externalAuthor', '{{name}} · from outside Orca', { name: line.name })}
        </p>
        <p className="select-text whitespace-pre-wrap text-sm text-chat-foreground [overflow-wrap:anywhere]">
          {line.text}
        </p>
      </section>
    )
  }
  return (
    <p data-group-peer-request className="text-center text-xs text-chat-foreground-faint">
      {line.kind === 'asked'
        ? t('bots.groups.peerAsked', '{{from}} asked {{to}}', line)
        : line.kind === 'told'
          ? t('bots.groups.peerTold', '{{from}} told {{to}}', line)
          : line.kind === 'read'
            ? t('bots.groups.peerReplyRead', "{{reader}} read {{peer}}'s reply", line)
            : line.kind === 'items'
              ? t('bots.groups.peerReadItems', '{{bot}} read an update to its items', line)
              : t(
                  'bots.groups.handoffsPaused',
                  'Paused after {{count}} hand-offs. Reply to continue.',
                  line
                )}
    </p>
  )
}
