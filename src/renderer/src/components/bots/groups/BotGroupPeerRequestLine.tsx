import { useTranslate } from '@/i18n/use-translate'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import { cn } from '@/lib/class-names'
import type { BotGroupMessage } from '../../../../../shared/bots/groups/bot-group'
import { botGroupPeerLine } from '../../../../../shared/bots/groups/bot-group-peer-line'

/** A bot-to-bot hand-off: who asked whom, or whose reply the asker read, between the owner's messages. */
export function BotGroupPeerRequestLine({
  message
}: {
  message: BotGroupMessage
}): React.JSX.Element | null {
  const t = useTranslate()
  useUiLanguageRevision()
  const line = botGroupPeerLine(message)
  // The answer right below names the bot already.
  if (line.kind === 'followed') {
    return null
  }
  const question = line.kind === 'asked' ? message.requester?.question : undefined
  return (
    <p
      data-group-peer-request
      className={cn(
        'text-center text-xs text-chat-foreground-faint',
        question && 'line-clamp-2 wrap-anywhere'
      )}
    >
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
      {question ? (
        <>
          {' '}
          — <bdi>{question}</bdi>
        </>
      ) : null}
    </p>
  )
}
