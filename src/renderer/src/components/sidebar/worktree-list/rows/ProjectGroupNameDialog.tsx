import { useSubmitAttempt, useFieldError } from '@/components/ui/field-error'
import React, { useCallback, useId, useRef, useState } from 'react'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { useCancelledDialogFocus } from '@/components/dismiss/use-cancelled-dialog-focus'
import { typingFocusTarget } from '@/components/languages/focus-return'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { preventOutsideDismissWhenDirty } from '@/lib/overlay-interaction/outside-dismiss-guard'
import { useTranslate } from '@/i18n/use-translate'

type ProjectGroupNameDialogProps = {
  open: boolean
  title: string
  description: string
  initialName: string
  confirmLabel: string
  onOpenChange: (open: boolean) => void
  onSubmit: (name: string) => Promise<void> | void
}

export function ProjectGroupNameDialog({
  open,
  title,
  description,
  initialName,
  confirmLabel,
  onOpenChange,
  onSubmit
}: ProjectGroupNameDialogProps): React.JSX.Element {
  const t = useTranslate()
  const inputRef = useRef<HTMLInputElement>(null)
  const inputId = useId()
  const [name, setName] = useState(initialName)
  const [submitting, setSubmitting] = useState(false)
  const [previousOpenState, setPreviousOpenState] = useState({ open, initialName })
  const mountedRef = useRef(true)
  const { markCancelled, focusProps } = useCancelledDialogFocus(typingFocusTarget)
  // After a save, too, nothing else takes the keyboard.
  const close = useCallback((): void => {
    markCancelled()
    onOpenChange(false)
  }, [markCancelled, onOpenChange])
  const trimmedName = name.trim()

  const handleDialogContentRef = useCallback((node: HTMLDivElement | null): void => {
    // Track content attachment so late saves cannot update closed dialog state.
    mountedRef.current = node !== null
  }, [])

  // Seed before paint so selection sees the current name instead of the prior draft.
  if (open !== previousOpenState.open || initialName !== previousOpenState.initialName) {
    setPreviousOpenState({ open, initialName })
    if (open) {
      // Preserve edited drafts when the localized suggestion changes.
      if (!previousOpenState.open || name === previousOpenState.initialName) {
        setName(initialName)
      }
      if (!previousOpenState.open) {
        setSubmitting(false)
      }
    }
  }

  const [attempted, setAttempted] = useSubmitAttempt(open)
  const nameError = useFieldError(attempted && !trimmedName)
  const handleSubmit = useCallback(
    async (event?: React.FormEvent<HTMLFormElement>) => {
      event?.preventDefault()
      setAttempted(true)
      if (!trimmedName || submitting) {
        return
      }
      setSubmitting(true)
      try {
        await onSubmit(trimmedName)
        if (mountedRef.current) {
          close()
        }
      } catch (error) {
        console.error('Failed to save project group name:', error)
        if (mountedRef.current) {
          setSubmitting(false)
        }
      }
    },
    [close, onSubmit, submitting, trimmedName, setAttempted]
  )

  return (
    <Dialog open={open} onOpenChange={(next) => (next ? onOpenChange(true) : close())}>
      <DialogContent
        ref={handleDialogContentRef}
        className="max-w-sm sm:max-w-sm"
        onInteractOutside={preventOutsideDismissWhenDirty(() => name !== initialName)}
        onCloseAutoFocus={focusProps.onCloseAutoFocus}
        onOpenAutoFocus={(event) => {
          focusProps.onOpenAutoFocus()
          event.preventDefault()
          inputRef.current?.focus()
          inputRef.current?.select()
        }}
      >
        <DialogHeader>
          <DialogTitle className="text-sm">{title}</DialogTitle>
          <DialogDescription className="text-xs">{description}</DialogDescription>
        </DialogHeader>
        <form className="space-y-4" onSubmit={handleSubmit}>
          <div className="space-y-1">
            <Label htmlFor={inputId} className="text-[11px] text-muted-foreground">
              {t('auto.components.sidebar.ProjectGroupNameDialog.83dfbc5313', 'Group Name')}
            </Label>
            <Input
              id={inputId}
              ref={inputRef}
              {...nameError.props}
              value={name}
              onChange={(event) => setName(event.target.value)}
              className="h-8 text-xs"
            />
            {nameError.hint}
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" size="sm" onClick={close}>
              {t('auto.components.sidebar.ProjectGroupNameDialog.d99a034073', 'Cancel')}
            </Button>
            <Button type="submit" size="sm" disabled={submitting}>
              {submitting
                ? t('auto.components.sidebar.ProjectGroupNameDialog.4a64e78822', 'Saving...')
                : confirmLabel}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
