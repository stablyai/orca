// @protected-copy scope=file
// Its text is outside the catalogs, so no language pack can reword what cancelling does.
import type React from 'react'
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { DialogCancel, DialogError } from '@/components/ui/dialog-parts'
import copy from '@/i18n/quibo/cancel-ticket-protected-copy.json'
import { QUIBO_SHELL_THEME_VARS } from './quibo-shell-types'
import type { QuiboSourcedTicket } from './quibo-work-items'

export type OnCancelTicket = (ticket: QuiboSourcedTicket) => Promise<string | null>

export function QuiboCancelTicketDialog({
  ticket,
  onCancelTicket,
  onClose,
  onReturnFocus
}: {
  ticket: QuiboSourcedTicket
  onCancelTicket: OnCancelTicket
  onClose: () => void
  onReturnFocus: () => void
}): React.JSX.Element {
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const confirm = async (): Promise<void> => {
    setBusy(true)
    const answer = await onCancelTicket(ticket)
    setBusy(false)
    setProblem(answer)
    if (answer === null) {
      onClose()
    }
  }
  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent
        size="confirm"
        initialFocus="cancel"
        busy={busy}
        className="dark"
        style={{ ...QUIBO_SHELL_THEME_VARS }}
        data-testid="quibo-cancel-ticket-dialog"
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          onReturnFocus()
        }}
      >
        <DialogHeader>
          <DialogTitle>{copy.title}</DialogTitle>
          <DialogDescription className="wrap-anywhere">
            {ticket.cardId} · {ticket.title}
          </DialogDescription>
        </DialogHeader>
        <p className="text-[13px] leading-normal text-muted-foreground">
          {ticket.status === 'running' ? copy.running : copy.idle}
        </p>
        {problem ? <DialogError>{problem}</DialogError> : null}
        <DialogFooter>
          <DialogCancel>{copy.keep}</DialogCancel>
          <Button
            type="button"
            variant="destructive"
            size="sm"
            disabled={busy}
            onClick={() => void confirm()}
          >
            {busy ? copy.busy : copy.action}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
