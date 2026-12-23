import type React from 'react'
import CommentMarkdown from '@/components/comment-markdown/CommentMarkdown'
import { Button } from '@/components/ui/button'
import { DelayedLoadingStatus } from '@/components/ui/DelayedLoadingStatus'
import { useTranslate } from '@/i18n/use-translate'
import type { NotionGetTaskResult, NotionTask } from '../../../../shared/notion/notion-tasks'
import { QuiboTicketNote, QuiboTicketSection, QuiboTicketTime } from './QuiboTicketSection'
import type { QuiboDrawerTicket } from './use-quibo-drawer-ticket'

export type QuiboNotionCard = {
  task: NotionTask
  boardName: string
  /** Null while it is read. */
  result: NotionGetTaskResult | null
  retry: () => void
}

export function QuiboTicketDescription({
  detail,
  card
}: {
  detail: QuiboDrawerTicket
  card: QuiboNotionCard | null
}): React.JSX.Element {
  const t = useTranslate()
  const result = card?.result
  const text = card ? (result?.ok ? result.markdown : '') : (detail.ticket?.body ?? '')
  return (
    <QuiboTicketSection id="description" title={t('quibo.shell.drawer.description', 'Description')}>
      {card && !result ? (
        <DelayedLoadingStatus
          label={t('quibo.shell.drawer.loadingCard', 'Loading the Notion page…')}
        />
      ) : result?.ok === false ? (
        <div role="alert" className="flex flex-col items-start gap-2">
          <p className="break-words text-destructive">
            {t(
              'quibo.shell.tasks.previewError',
              'Could not load this ticket preview right now. Try refreshing.'
            )}
          </p>
          <Button variant="outline" size="xs" onClick={card?.retry}>
            {t('quibo.shell.retry', 'Retry')}
          </Button>
        </div>
      ) : text.trim() ? (
        <div className="min-w-0 text-sm break-words">
          <CommentMarkdown content={text} variant="document" expandImages />
        </div>
      ) : (
        <QuiboTicketNote>
          {card
            ? t('quibo.shell.tasks.noDescription', 'No description yet.')
            : t(
                'quibo.shell.tasks.noTicketDescription',
                'No description written for this ticket yet.'
              )}
        </QuiboTicketNote>
      )}
      {card && result?.ok && result.truncated ? (
        <QuiboTicketNote>
          {t(
            'quibo.shell.drawer.truncated',
            'This page is long. Open it in {{place}} to read the rest.',
            { place: card.boardName }
          )}
        </QuiboTicketNote>
      ) : null}
      {detail.ticket ? (
        <p className="flex gap-2 text-2xs text-muted-foreground">
          {t('quibo.shell.drawer.updated', 'Last change')}
          <QuiboTicketTime at={detail.ticket.updatedAt} />
        </p>
      ) : null}
    </QuiboTicketSection>
  )
}
