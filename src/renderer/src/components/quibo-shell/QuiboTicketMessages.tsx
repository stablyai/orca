import type React from 'react'
import CommentMarkdown from '@/components/comment-markdown/CommentMarkdown'
import { useTranslate } from '@/i18n/use-translate'
import type { QuiboTicketComments } from '../../../../shared/quibo/ticket-comments'
import { QuiboTicketNote, QuiboTicketSection, QuiboTicketTime } from './QuiboTicketSection'

/** What agents and people wrote on the ticket, newest first; only the newest until it is expanded. */
export function QuiboTicketMessages({
  messages,
  all,
  children
}: {
  messages: QuiboTicketComments | null
  all: boolean
  /** Shown under the messages, such as a way to answer them. */
  children?: React.ReactNode
}): React.JSX.Element | null {
  const t = useTranslate()
  const ready = messages?.status === 'ready'
  const newestFirst = ready ? messages.comments.toReversed() : []
  const unread = messages !== null && !ready
  if (!unread && newestFirst.length === 0 && !children) {
    return null
  }
  // One layout for every state: `children` may hold a half-typed answer, which a new mount loses.
  return (
    <QuiboTicketSection
      id="messages"
      title={t('quibo.shell.drawer.messages', 'Messages')}
      count={newestFirst.length}
    >
      {unread ? (
        <QuiboTicketNote>
          {messages.status === 'needs-update'
            ? t(
                'quibo.shell.drawer.messagesNeedUpdate',
                'Update Quibo on this ticket’s computer to read its messages.'
              )
            : t('quibo.shell.drawer.messagesUnread', 'Could not read the messages right now.')}
        </QuiboTicketNote>
      ) : null}
      {newestFirst.length > 0 ? (
        <ol className="flex flex-col gap-2">
          {(all ? newestFirst : newestFirst.slice(0, 1)).map(({ id, at, text }) => (
            <li
              key={id}
              className="flex min-w-0 flex-col gap-1.5 rounded-md border border-border bg-card px-2.5 py-2"
            >
              <span className="text-2xs">
                <QuiboTicketTime at={at} />
              </span>
              <div className="min-w-0 text-sm break-words">
                <CommentMarkdown content={text} variant="document" />
              </div>
            </li>
          ))}
        </ol>
      ) : null}
      {children}
    </QuiboTicketSection>
  )
}
