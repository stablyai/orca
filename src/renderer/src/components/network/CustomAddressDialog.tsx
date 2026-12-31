import React, { useState } from 'react'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { preventOutsideDismissWhenDirty } from '@/lib/overlay-interaction/outside-dismiss-guard'
import { Loader2 } from 'lucide-react'

export type CustomAddressValidator = (input: string) => { ok: true; value: string } | { ok: false }

export type CustomAddressDialogCopy = {
  title: string
  description: string
  inputLabel: string
  placeholder: string
  hint: string
  cancel: string
  confirm: string
  confirmationError?: string
}

type CustomAddressDialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  // Reopening a custom selection should show its current value.
  initialValue?: string
  validate: CustomAddressValidator
  copy: CustomAddressDialogCopy
  inputId: string
  onConfirm: (value: string) => boolean | void | Promise<boolean | void>
}

// Callers supply grammar/copy; Mobile also accepts full HTTP(S)/WebSocket URLs.
export function CustomAddressDialog({
  open,
  onOpenChange,
  initialValue,
  validate,
  copy,
  inputId,
  onConfirm
}: CustomAddressDialogProps): React.JSX.Element {
  const [value, setValue] = useState(initialValue ?? '')
  const [attempted, setAttempted] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [confirmationFailed, setConfirmationFailed] = useState(false)

  // Reset on open so canceled edits cannot leak into later visits.
  const [seededFor, setSeededFor] = useState({ open, initialValue })
  if (seededFor.open !== open || seededFor.initialValue !== initialValue) {
    setSeededFor({ open, initialValue })
    if (open) {
      setAttempted(false)
      setValue(initialValue ?? '')
    }
  }

  const close = (): void => {
    setSubmitting(false)
    setConfirmationFailed(false)
    onOpenChange(false)
  }

  const handleOpenChange = (nextOpen: boolean): void => {
    if (nextOpen) {
      onOpenChange(true)
    } else if (!submitting) {
      close()
    }
  }

  const parsed = validate(value)
  const showInvalid = attempted && !parsed.ok

  const submit = async (): Promise<void> => {
    setAttempted(true)
    if (!parsed.ok || submitting) {
      return
    }
    setSubmitting(true)
    setConfirmationFailed(false)
    try {
      if ((await onConfirm(parsed.value)) !== false) {
        close()
      } else {
        setConfirmationFailed(true)
      }
    } catch {
      setConfirmationFailed(true)
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent
        className="sm:max-w-md"
        onInteractOutside={preventOutsideDismissWhenDirty(() => value !== (initialValue ?? ''))}
      >
        <DialogHeader>
          <DialogTitle>{copy.title}</DialogTitle>
          <DialogDescription>{copy.description}</DialogDescription>
        </DialogHeader>
        <div className="space-y-2">
          <Label htmlFor={inputId}>{copy.inputLabel}</Label>
          <Input
            id={inputId}
            autoFocus
            value={value}
            disabled={submitting}
            aria-invalid={showInvalid}
            aria-describedby={`${inputId}-hint`}
            placeholder={copy.placeholder}
            onChange={(e) => {
              setValue(e.target.value)
              setConfirmationFailed(false)
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                void submit()
              }
            }}
          />
          <p
            id={`${inputId}-hint`}
            role={showInvalid ? 'alert' : undefined}
            className={showInvalid ? 'text-xs text-destructive' : 'text-xs text-muted-foreground'}
          >
            {copy.hint}
          </p>
          {confirmationFailed ? (
            <p className="text-xs text-destructive" role="alert">
              {copy.confirmationError ?? copy.hint}
            </p>
          ) : null}
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" disabled={submitting} onClick={close}>
            {copy.cancel}
          </Button>
          <Button type="button" disabled={submitting} onClick={() => void submit()}>
            {submitting ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}
            {copy.confirm}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
