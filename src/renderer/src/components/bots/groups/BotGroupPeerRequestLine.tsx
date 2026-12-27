import { useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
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
  const peer = (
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
  if (line.kind !== 'asked' || !line.question) {
    return peer
  }
  return (
    <div className="flex flex-col items-center gap-1">
      {peer}
      <PeerQuestion question={line.question} />
    </div>
  )
}

/** The asker's words, cut to two lines until clicked open. */
function PeerQuestion({ question }: { question: string }): React.JSX.Element {
  const [expanded, setExpanded] = useState(false)
  const className =
    'block max-w-xl whitespace-pre-wrap text-center text-xs text-chat-foreground-faint [overflow-wrap:anywhere]'
  if (question.length <= 160 && !question.includes('\n')) {
    return (
      <p data-group-peer-question className={className}>
        {question}
      </p>
    )
  }
  return (
    <button
      type="button"
      data-group-peer-question
      aria-expanded={expanded}
      title={expanded ? undefined : question}
      onClick={() => setExpanded((open) => !open)}
      className={`${className} cursor-pointer hover:text-chat-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none`}
    >
      <span className={expanded ? 'block' : 'line-clamp-2'}>{question}</span>
    </button>
  )
}
