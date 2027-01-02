import { ChevronRight } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import { cn } from '@/lib/class-names'
import type { BotGroupMessage } from '../../../../../shared/bots/groups/bot-group'
import { botGroupPeerLine } from '../../../../../shared/bots/groups/bot-group-peer-line'

const LINE_CLASS = 'text-center text-xs text-chat-foreground-faint'

/** A bot-to-bot hand-off: who asked whom and what, or whose reply the asker read, between the owner's messages. */
export function BotGroupPeerRequestLine({
  message,
  disclosure = null
}: {
  message: BotGroupMessage
  /** Set when the line opens and closes the answer below it. */
  disclosure?: { open: boolean; toggle: () => void } | null
}): React.JSX.Element | null {
  const t = useTranslate()
  useUiLanguageRevision()
  const line = botGroupPeerLine(message)
  if (!line) {
    return null
  }
  const words = 'words' in line ? line.words : undefined
  const content = (
    <>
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
      {disclosure ? (
        <ChevronRight
          aria-hidden
          className={cn(
            'ms-0.5 inline size-3.5 transition-transform motion-reduce:transition-none',
            disclosure.open && 'rotate-90'
          )}
        />
      ) : null}
      {words ? (
        <span
          dir="auto"
          title={words}
          className="mx-auto mt-0.5 line-clamp-2 max-w-prose text-chat-foreground"
        >
          {words}
        </span>
      ) : null}
    </>
  )
  return disclosure ? (
    <button
      type="button"
      data-group-peer-request
      aria-expanded={disclosure.open}
      onClick={disclosure.toggle}
      className={cn(
        LINE_CLASS,
        'block w-full rounded-sm hover:text-chat-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'
      )}
    >
      {content}
    </button>
  ) : (
    <p data-group-peer-request className={LINE_CLASS}>
      {content}
    </p>
  )
}
