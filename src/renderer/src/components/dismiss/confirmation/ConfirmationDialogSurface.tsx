import React, { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { DialogCancel } from '@/components/ui/dialog-parts'
import type { ConfirmationDialogOptions } from '@/lib/confirmation/confirmation-dialog-context'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'

export type ConfirmationDialogRequest = {
  id: number
  opener?: Element | null
  options: ConfirmationDialogOptions
  resolve: (confirmed: boolean) => void
}

/** The aria-labelledby fallback covers DropdownMenu only, excluding ContextMenu and submenus. */
function restoreTarget(opener: Element | null | undefined): HTMLElement | null {
  if (!(opener instanceof HTMLElement)) {
    return null
  }
  if (opener.isConnected) {
    return opener
  }
  const id = opener.closest('[role="menu"]')?.getAttribute('aria-labelledby')
  return id ? document.getElementById(id) : null
}

/** The confirm footer's "Don't ask again", for the provider and for confirms drawn in place. */
export function ConfirmationDontAskAgain({
  checked,
  onCheckedChange,
  label
}: {
  checked: boolean
  onCheckedChange: (checked: boolean) => void
  label?: string
}): React.JSX.Element {
  const t = useTranslate()
  const id = useId()
  return (
    <>
      <Checkbox
        id={id}
        checked={checked}
        onCheckedChange={(next) => onCheckedChange(next === true)}
      />
      <Label htmlFor={id} variant="dialog-muted">
        {label ?? t('auto.components.confirmation.dialog.92bac3217e', "Don't ask again")}
      </Label>
    </>
  )
}

function ConfirmationHeader({
  options,
  className
}: {
  options: ConfirmationDialogOptions | undefined
  className?: string
}): React.JSX.Element {
  return (
    <DialogHeader className={className}>
      <DialogTitle>{options?.title}</DialogTitle>
      {options?.subtitle ? (
        <div className="min-w-0 text-[13px] leading-normal text-muted-foreground">
          {options.subtitle}
        </div>
      ) : null}
      {options?.description ? (
        // Callers pass multi-line descriptions (e.g. one path per line) and their own wrapping.
        <DialogDescription>
          <span className={cn('block whitespace-pre-line', options.descriptionClassName)}>
            {options.description}
          </span>
        </DialogDescription>
      ) : null}
    </DialogHeader>
  )
}

export function ConfirmationDialogSurface({
  activeRequest,
  onSettle
}: {
  activeRequest: ConfirmationDialogRequest | null
  onSettle: (
    request: ConfirmationDialogRequest,
    confirmed: boolean,
    dontAskAgain: boolean,
    fieldValues: Record<string, string>
  ) => void
}): React.JSX.Element {
  const t = useTranslate()
  const confirmButtonRef = useRef<HTMLButtonElement>(null)
  const cancelButtonRef = useRef<HTMLButtonElement>(null)
  const alternativeButtonRef = useRef<HTMLButtonElement>(null)
  const firstInputRef = useRef<HTMLInputElement>(null)
  const [dontAskAgain, setDontAskAgain] = useState(false)
  const [fieldValues, setFieldValues] = useState<Record<string, string>>({})
  const [lastDisplayedRequest, setLastDisplayedRequest] =
    useState<ConfirmationDialogRequest | null>(activeRequest)
  if (activeRequest && activeRequest !== lastDisplayedRequest) {
    setLastDisplayedRequest(activeRequest)
  }
  // Why: Radix keeps dialog content mounted while closing; keep labels stable without a post-render Effect.
  const displayedRequest = activeRequest ?? lastDisplayedRequest
  const options = displayedRequest?.options
  // Why Cancel: the "Don't ask again" checkbox now comes first, and Enter must not confirm by accident.
  const initialFocus = options?.initialFocus ?? (options?.fields ? undefined : 'cancel')
  const activeRequestId = activeRequest?.id

  // Reset per-request form inputs whenever the active request changes (including abort).
  useEffect(() => {
    setDontAskAgain(false)
    setFieldValues({})
  }, [activeRequestId])

  useLayoutEffect(() => {
    if (activeRequestId === undefined) {
      return
    }
    const target =
      initialFocus === 'confirm'
        ? confirmButtonRef.current
        : initialFocus === 'cancel'
          ? (cancelButtonRef.current ?? confirmButtonRef.current)
          : initialFocus === 'alternative'
            ? alternativeButtonRef.current
            : firstInputRef.current
    target?.focus()
    // Why: queued confirms reuse the scrolled dialog; re-focusing a focused button doesn't scroll.
    target?.scrollIntoView({ block: 'nearest' })
  }, [activeRequestId, initialFocus])

  const openingGesture = displayedRequest?.options.ignoresOpeningGesture
  const guarded = openingGesture === true || openingGesture === 'buttons'
  // Why: the gesture that opened the prompt may still be repeating or clicking, and either answer can stick.
  const ignoreRepeatedKey = (event: React.KeyboardEvent): void => {
    if (guarded && event.repeat) {
      event.preventDefault()
    }
  }
  const isFreshClick = (event: React.MouseEvent): boolean => !guarded || event.detail <= 1

  const settle = (confirmed: boolean): void => {
    if (!activeRequest) {
      return
    }
    onSettle(activeRequest, confirmed, dontAskAgain, fieldValues)
    setDontAskAgain(false)
    setFieldValues({})
  }

  return (
    <Dialog open={activeRequest !== null} onOpenChange={(open) => !open && settle(false)}>
      <DialogContent
        size="confirm"
        scrollable
        surface={options?.surface}
        className={options?.aboveMenus ? 'z-[80]' : undefined}
        overlayClassName={options?.aboveMenus ? 'z-[80]' : undefined}
        initialFocus={initialFocus === 'cancel' ? 'cancel' : undefined}
        onInteractOutside={(event) => {
          if (openingGesture === true) {
            event.preventDefault()
          }
        }}
        onOpenAutoFocus={(event) => {
          if (activeRequest?.options.initialFocus === 'confirm') {
            event.preventDefault()
            confirmButtonRef.current?.focus()
          } else if (activeRequest?.options.initialFocus === 'alternative') {
            event.preventDefault()
            alternativeButtonRef.current?.focus()
          }
        }}
        onCloseAutoFocus={() => {
          // Why: Radix returns focus only to a DialogTrigger; a confirm has none, so focus falls to body.
          const active = document.activeElement
          if (!active || active === document.body) {
            restoreTarget(displayedRequest?.opener)?.focus({ preventScroll: true })
          }
        }}
      >
        {options?.media ? (
          <div className="flex min-w-0 items-center gap-3">
            {options.media}
            <ConfirmationHeader options={options} className="min-w-0 flex-1" />
          </div>
        ) : (
          <ConfirmationHeader options={options} />
        )}
        {options?.details}
        {options?.fields ? (
          <div className="space-y-3">
            {options.fields.inputs.map((field, index) => (
              <div key={field.id} className="space-y-2">
                <Label htmlFor={`confirmation-dialog-field-${field.id}`}>{field.label}</Label>
                <Input
                  ref={index === 0 ? firstInputRef : undefined}
                  id={`confirmation-dialog-field-${field.id}`}
                  type={field.type ?? 'text'}
                  autoComplete={field.autoComplete}
                  value={fieldValues[field.id] ?? field.defaultValue ?? ''}
                  onChange={(event) => {
                    const { value } = event.target
                    setFieldValues((current) => ({ ...current, [field.id]: value }))
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault()
                      if (!(guarded && event.repeat)) {
                        settle(true)
                      }
                    }
                  }}
                />
              </div>
            ))}
          </div>
        ) : null}
        <DialogFooter
          start={
            options?.dontAskAgain ? (
              <>
                <Checkbox
                  id="confirmation-dialog-dont-ask-again"
                  checked={dontAskAgain}
                  onCheckedChange={(checked) => setDontAskAgain(checked === true)}
                />
                <Label htmlFor="confirmation-dialog-dont-ask-again" variant="dialog-muted">
                  {options.dontAskAgain.label ??
                    t('auto.components.confirmation.dialog.92bac3217e', "Don't ask again")}
                </Label>
              </>
            ) : null
          }
        >
          {options?.acknowledgeOnly ? null : (
            <DialogCancel
              ref={cancelButtonRef}
              onKeyDown={ignoreRepeatedKey}
              onClick={(event) => {
                event.preventDefault()
                if (!isFreshClick(event)) {
                  return
                }
                activeRequest?.options.onCancelClicked?.()
                settle(false)
              }}
            >
              {options?.cancelLabel ??
                t('auto.components.confirmation.dialog.56f5c60e0c', 'Cancel')}
            </DialogCancel>
          )}
          {options?.alternative ? (
            <Button
              ref={alternativeButtonRef}
              type="button"
              size="sm"
              variant="secondary"
              onKeyDown={ignoreRepeatedKey}
              onClick={(event) => {
                if (isFreshClick(event)) {
                  activeRequest?.options.alternative?.onSelected()
                  settle(false)
                }
              }}
            >
              {options.alternative.label}
            </Button>
          ) : null}
          <Button
            ref={confirmButtonRef}
            type="button"
            size="sm"
            variant={options?.confirmVariant ?? 'default'}
            onKeyDown={ignoreRepeatedKey}
            onClick={(event) => {
              if (isFreshClick(event)) {
                settle(true)
              }
            }}
          >
            {options?.confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
