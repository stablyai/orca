import type React from 'react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { mergedCell, StatusText, type QuiboPipelineRowActions } from './QuiboPipelineRow'
import { QuiboTicketCard, QuiboTicketPill, QuiboTicketSection } from './QuiboTicketSection'
import { QuiboTicketStatus } from './QuiboTicketStage'
import type { QuiboSourcedTicket } from './quibo-work-items'
import type { QuiboDrawerTicket } from './use-quibo-drawer-ticket'

/** The other tickets of a change that spans several apps, each with its own pull request. */
export function QuiboLinkedTickets({
  linked,
  onOpenTicket,
  onOpenUrl
}: Pick<QuiboDrawerTicket, 'linked'> & {
  onOpenTicket: (ticket: QuiboSourcedTicket) => void
} & Pick<QuiboPipelineRowActions, 'onOpenUrl'>): React.JSX.Element | null {
  const t = useTranslate()
  if (linked.length === 0) {
    return null
  }
  return (
    <QuiboTicketSection
      id="linked-tickets"
      title={t('quibo.shell.drawer.linkedTickets', 'Linked tickets')}
      count={linked.length}
    >
      <ul className="flex flex-col gap-2">
        {linked.map(({ ticket, row }) => {
          const pr = row?.card.pr
          const prUrl = row?.prUrl
          return (
            <li key={ticket.key}>
              <QuiboTicketCard>
                <div className="flex min-w-0 flex-1 flex-col items-start gap-0.5">
                  <Button
                    variant="link"
                    size="inlineText"
                    className="max-w-full min-w-0"
                    onClick={() => onOpenTicket(ticket)}
                  >
                    <span className="truncate text-xs font-medium">{ticket.title}</span>
                  </Button>
                  <span className="flex max-w-full min-w-0 items-center gap-1.5 text-2xs text-muted-foreground">
                    <span className="shrink-0 font-mono">{ticket.cardId}</span>
                    {ticket.appName ? <span className="truncate">{ticket.appName}</span> : null}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  {pr ? (
                    <QuiboTicketPill>
                      {prUrl ? (
                        <Button variant="link" size="inlineText" onClick={() => onOpenUrl(prUrl)}>
                          <span className="font-mono">{pr.label}</span>
                        </Button>
                      ) : (
                        <span className="font-mono">{pr.label}</span>
                      )}
                      {row.prState ? <StatusText cell={mergedCell(row.prState, t)} /> : null}
                    </QuiboTicketPill>
                  ) : null}
                  <QuiboTicketStatus detail={{ row }} />
                </div>
              </QuiboTicketCard>
            </li>
          )
        })}
      </ul>
    </QuiboTicketSection>
  )
}
