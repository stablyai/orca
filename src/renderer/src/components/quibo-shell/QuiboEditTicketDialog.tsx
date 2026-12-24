import type React from 'react'
import { useId, useState } from 'react'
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
import { useRequiredField } from '@/components/ui/field-error'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { useTranslate } from '@/i18n/use-translate'
import type { QuiboEditTicketArgs } from '../../../../shared/rpc-contract/quibo/control-room-params'
import { QUIBO_SHELL_THEME_VARS } from './quibo-shell-types'
import type { QuiboSourcedTicket } from './quibo-work-items'

export type QuiboTicketEdit = Pick<QuiboEditTicketArgs, 'title' | 'body'>
/** Answers what went wrong; null when the engine took it. */
export type OnEditTicket = (
  ticket: QuiboSourcedTicket,
  edit: QuiboTicketEdit
) => Promise<string | null>

export function QuiboEditTicketDialog({
  ticket,
  onEditTicket,
  onClose,
  onReturnFocus
}: {
  /** As it was when the dialog opened. */
  ticket: QuiboSourcedTicket
  onEditTicket: OnEditTicket
  onClose: () => void
  onReturnFocus: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const id = useId()
  const [title, setTitle] = useState(ticket.title)
  const [body, setBody] = useState(ticket.body)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const titleField = useRequiredField(title)

  const submit = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault()
    if (!titleField.validate() || busy) {
      return
    }
    const edit: QuiboTicketEdit = {
      ...(title.trim() === ticket.title ? {} : { title: { from: ticket.title, to: title.trim() } }),
      ...(body === ticket.body ? {} : { body: { from: ticket.body, to: body } })
    }
    if (!edit.title && !edit.body) {
      onClose()
      return
    }
    setBusy(true)
    const answer = await onEditTicket(ticket, edit)
    setBusy(false)
    setProblem(answer)
    if (answer === null) {
      onClose()
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent
        scrollable
        busy={busy}
        className="dark"
        style={{ ...QUIBO_SHELL_THEME_VARS }}
        data-testid="quibo-edit-ticket"
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          onReturnFocus()
        }}
      >
        <DialogHeader>
          <DialogTitle>
            {t('quibo.shell.editTicket.title', 'Edit {{ticket}}', { ticket: ticket.cardId })}
          </DialogTitle>
          <DialogDescription>
            {ticket.status === 'running'
              ? t(
                  'quibo.shell.editTicket.running',
                  'The agent at work keeps the text it started with. The next one reads yours.'
                )
              : t('quibo.shell.editTicket.idle', 'The next agent on this ticket reads your text.')}
          </DialogDescription>
        </DialogHeader>
        <form id={id} className="space-y-4" onSubmit={(event) => void submit(event)} noValidate>
          <div className="space-y-1.5">
            <Label htmlFor={`${id}-title`}>{t('quibo.shell.tasks.newTitle', 'Title')}</Label>
            <Input
              id={`${id}-title`}
              autoFocus
              autoComplete="off"
              maxLength={300}
              value={title}
              disabled={busy}
              onChange={(event) => setTitle(event.target.value)}
              {...titleField.props}
            />
            {titleField.hint}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={`${id}-body`}>
              {t('quibo.shell.tasks.newBody', 'Description (optional)')}
            </Label>
            <Textarea
              id={`${id}-body`}
              rows={8}
              maxLength={20_000}
              value={body}
              disabled={busy}
              onChange={(event) => setBody(event.target.value)}
            />
          </div>
        </form>
        {problem ? <DialogError>{problem}</DialogError> : null}
        <DialogFooter>
          <DialogCancel>{t('quibo.shell.tasks.newCancel', 'Cancel')}</DialogCancel>
          <Button type="submit" form={id} size="sm" disabled={busy}>
            {busy
              ? t('quibo.shell.editTicket.saving', 'Saving…')
              : t('quibo.shell.editTicket.save', 'Save')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
