import type React from 'react'
import { useRef, useState } from 'react'
import { CircleX, Ellipsis, Pencil } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { QuiboCancelTicketDialog, type OnCancelTicket } from './QuiboCancelTicketDialog'
import { QuiboEditTicketDialog, type OnEditTicket } from './QuiboEditTicketDialog'
import type { QuiboSourcedTicket } from './quibo-work-items'

/** Missing where it would be empty: a closed ticket, or a role the engine would refuse. */
export function QuiboTicketMenu({
  ticket,
  actorRole,
  onCancelTicket,
  onEditTicket
}: {
  ticket: QuiboSourcedTicket | null
  actorRole: string | null
  onCancelTicket: OnCancelTicket
  /** Null for a ticket whose text is kept elsewhere, as in Notion. */
  onEditTicket: OnEditTicket | null
}): React.JSX.Element | null {
  const t = useTranslate()
  const triggerRef = useRef<HTMLButtonElement>(null)
  const [asked, setAsked] = useState<QuiboSourcedTicket | null>(null)
  const [edited, setEdited] = useState<QuiboSourcedTicket | null>(null)
  const returnFocus = (): void =>
    (
      triggerRef.current ?? document.querySelector<HTMLElement>('[data-quibo-ticket-drawer]')
    )?.focus()
  const changeable =
    ticket !== null &&
    !ticket.heldBy &&
    actorRole !== 'viewer' &&
    !['done', 'cancelled', 'stopping'].includes(ticket.status)
  return (
    <>
      {changeable ? (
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
            {onEditTicket ? (
              <DropdownMenuItem onSelect={() => setEdited(ticket)}>
                <Pencil />
                {t('quibo.shell.editTicket.menu', 'Edit ticket…')}
              </DropdownMenuItem>
            ) : null}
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
          onReturnFocus={returnFocus}
        />
      ) : null}
      {edited && onEditTicket ? (
        <QuiboEditTicketDialog
          ticket={edited}
          onEditTicket={onEditTicket}
          onClose={() => setEdited(null)}
          onReturnFocus={returnFocus}
        />
      ) : null}
    </>
  )
}
