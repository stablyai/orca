import { LoaderCircle, RefreshCw } from 'lucide-react'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { useBoardTickets } from './use-board-tickets'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { RailPageScroll } from '@/components/rail-page/RailPage'
import { useTranslate } from '@/i18n/use-translate'
import {
  BOARD_COLUMNS,
  type BoardColumn,
  type BoardTicket
} from '../../../../../packages/quibo/src/tickets/board-tickets'

function TicketCard({ ticket }: { ticket: BoardTicket }): React.JSX.Element {
  const meta = [ticket.assignees.join(', '), ticket.priority].filter(Boolean).join(' · ')
  return (
    <li className="rounded-md border border-border/50 bg-card px-3 py-2 shadow-sm">
      <span className="block text-sm text-foreground">{ticket.title}</span>
      <span className="mt-1 flex items-center gap-2 text-2xs text-muted-foreground">
        <span>{ticket.id}</span>
        {meta ? <span className="truncate">{meta}</span> : null}
      </span>
    </li>
  )
}

export function NotionTaskBoard({ target }: { target: RuntimeClientTarget }): React.JSX.Element {
  const t = useTranslate()
  const board = useBoardTickets(target)
  const columnLabels: Record<BoardColumn, string> = {
    queued: t('auto.components.TaskPage.boardQueued', 'Queued'),
    spec: t('auto.components.TaskPage.boardSpec', 'Spec'),
    'in-progress': t('auto.components.TaskPage.boardInProgress', 'In progress'),
    review: t('auto.components.TaskPage.boardReview', 'Review'),
    done: t('auto.components.TaskPage.boardDone', 'Done')
  }
  return (
    <div className="@container flex min-h-0 max-h-full flex-col overflow-hidden bg-background">
      <div className="flex min-h-10 flex-none items-center justify-between gap-3 border-b border-border/50 bg-muted/35 px-(--rail-page-gutter) py-1">
        <div className="flex items-baseline gap-2">
          <span className="text-[11px] font-medium uppercase tracking-[0.12em] text-muted-foreground">
            {t('auto.components.TaskPage.boardTitle', 'Board')}
          </span>
          <span className="text-2xs text-muted-foreground">{board.tickets.length}</span>
        </div>
        <Button
          variant="ghost"
          size="icon-sm"
          onClick={board.sync}
          disabled={board.syncing}
          aria-label={t('auto.components.TaskPage.boardSync', 'Sync from Notion')}
        >
          {board.syncing ? <LoaderCircle className="animate-spin" /> : <RefreshCw />}
        </Button>
      </div>
      {board.error ? (
        <div
          role="alert"
          className="flex flex-none items-center justify-between gap-3 border-b border-border/50 px-(--rail-page-gutter) py-2 text-xs text-destructive"
        >
          <span>{board.error}</span>
          <Button variant="outline" size="sm" onClick={board.sync}>
            {t('auto.components.TaskPage.notionRetry', 'Retry')}
          </Button>
        </div>
      ) : null}
      <RailPageScroll className="min-h-0 flex-1 overflow-auto scrollbar-sleek">
        <div className="flex min-w-max gap-3 px-(--rail-page-gutter) py-3">
          {BOARD_COLUMNS.map((column) => {
            const tickets = board.tickets.filter((ticket) => ticket.column === column)
            return (
              <section key={column} className="flex w-64 flex-none flex-col gap-2">
                <header className="flex items-center gap-2">
                  <span className="text-xs font-medium text-foreground">
                    {columnLabels[column]}
                  </span>
                  <Badge variant="secondary">{tickets.length}</Badge>
                </header>
                <ul className="flex flex-col gap-2">
                  {tickets.map((ticket) => (
                    <TicketCard key={ticket.id} ticket={ticket} />
                  ))}
                </ul>
              </section>
            )
          })}
        </div>
      </RailPageScroll>
    </div>
  )
}
