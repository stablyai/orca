import type React from 'react'
import { useRef, useState } from 'react'
import { CircleX, Ellipsis } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { QuiboCancelTicketDialog, type OnCancelTicket } from './QuiboCancelTicketDialog'
import type { QuiboSourcedTicket } from './quibo-work-items'

/** Missing where it would be empty: a closed ticket, or a role the engine would refuse. */
export function QuiboTicketMenu({
  ticket,
  actorRole,
  onCancelTicket
}: {
  ticket: QuiboSourcedTicket | null
  actorRole: string | null
  onCancelTicket: OnCancelTicket
}): React.JSX.Element | null {
  const t = useTranslate()
  const triggerRef = useRef<HTMLButtonElement>(null)
  const [asked, setAsked] = useState<QuiboSourcedTicket | null>(null)
  const cancellable =
    ticket !== null &&
    !ticket.heldBy &&
    actorRole !== 'viewer' &&
    !['done', 'cancelled', 'stopping'].includes(ticket.status)
  return (
    <>
      {cancellable ? (
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <Button
              ref={triggerRef}
              variant="ghost"
              size="icon-xs"
              aria-label={t('quibo.shell.drawer.moreActions', 'More actions')}
              data-testid="quibo-ticket-menu"
            >
              <Ellipsis />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem variant="destructive" onSelect={() => setAsked(ticket)}>
              <CircleX />
              {t('quibo.shell.cancelTicket.menu', 'Cancel ticket…')}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
      {asked ? (
        <QuiboCancelTicketDialog
          ticket={asked}
          onCancelTicket={onCancelTicket}
          onClose={() => setAsked(null)}
          onReturnFocus={() =>
            (
              triggerRef.current ??
              document.querySelector<HTMLElement>('[data-quibo-ticket-drawer]')
            )?.focus()
          }
        />
      ) : null}
    </>
  )
}
