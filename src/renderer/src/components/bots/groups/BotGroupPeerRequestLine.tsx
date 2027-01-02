import { useTranslate } from '@/i18n/use-translate'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import type { BotGroupMessage } from '../../../../../shared/bots/groups/bot-group'
import { botGroupPeerLine } from '../../../../../shared/bots/groups/bot-group-peer-line'

/** A bot-to-bot hand-off: who asked whom and what, or whose reply the asker read, between the owner's messages. */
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
      {'words' in line && line.words ? (
        <span
          dir="auto"
          title={line.words}
          className="mx-auto mt-0.5 line-clamp-2 max-w-prose text-chat-foreground"
        >
          {line.words}
        </span>
      ) : null}
    </p>
  )
}
