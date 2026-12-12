import React, { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { focusFirstAvailable } from '@/lib/overlay-interaction/focus-return'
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
import type { ConfirmationDialogOptions } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'

export type ConfirmationDialogRequest = {
  id: number
  options: ConfirmationDialogOptions
  resolve: (confirmed: boolean) => void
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
  className,
  titleRef
}: {
  options: ConfirmationDialogOptions | undefined
  className?: string
  /** Scrollable only: the title can hold focus while a tall dialog's buttons are off screen. */
  titleRef?: React.Ref<HTMLHeadingElement>
}): React.JSX.Element {
  return (
    <DialogHeader className={className}>
      <DialogTitle ref={titleRef} focusable={titleRef !== undefined}>
        {options?.title}
      </DialogTitle>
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

function pickInitialFocus(
  initialFocus: ConfirmationDialogOptions['initialFocus'],
  confirm: React.RefObject<HTMLButtonElement | null>,
  cancel: React.RefObject<HTMLButtonElement | null>,
  input: React.RefObject<HTMLInputElement | null>
): HTMLElement | null {
  return initialFocus === 'confirm'
    ? confirm.current
    : initialFocus === 'cancel'
      ? (cancel.current ?? confirm.current)
      : input.current
}

/** Where a scrollable confirm starts, decided only as a request opens or the queue advances, so
 *  focus never moves after that. It starts at the top. Taller than the window, focus rests on the
 *  title: the usual Cancel would sit off screen, where a fresh Space or Enter answers unseen, and
 *  Tab still reaches each button and scrolls it into view. When it fits, the usual target; taller
 *  without a title, the usual target scrolled into view. */
function focusScrollableStart(
  content: HTMLElement,
  title: HTMLElement | null,
  fallback: HTMLElement | null
): void {
  content.scrollTop = 0
  const overflows = content.scrollHeight > content.clientHeight + 1
  if (overflows && title) {
    title.focus({ preventScroll: true })
  } else {
    fallback?.focus({ preventScroll: !overflows })
  }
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
  const contentRef = useRef<HTMLDivElement>(null)
  const titleRef = useRef<HTMLHeadingElement>(null)
  const openerRef = useRef<HTMLElement | null>(null)
  const confirmButtonRef = useRef<HTMLButtonElement>(null)
  const cancelButtonRef = useRef<HTMLButtonElement>(null)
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
  const scrollable = options?.scrollable ?? false
  const returnFocus = options?.returnFocus ?? false
  const activeRequestId = activeRequest?.id

  // Reset per-request form inputs whenever the active request changes (including abort).
  useEffect(() => {
    setDontAskAgain(false)
    setFieldValues({})
  }, [activeRequestId])

  // Before the effect below moves focus in: where focus was, to return it there on close. A queued
  // request, or a reopen while the last one fades out, starts inside the dialog and keeps the first.
  useLayoutEffect(() => {
    const active = document.activeElement
    if (
      returnFocus === true &&
      activeRequestId !== undefined &&
      active instanceof HTMLElement &&
      active !== active.ownerDocument.body &&
      !contentRef.current?.contains(active)
    ) {
      openerRef.current = active
    }
  }, [activeRequestId, returnFocus])

  useLayoutEffect(() => {
    if (activeRequestId === undefined) {
      return
    }
    const fallback = pickInitialFocus(
      initialFocus,
      confirmButtonRef,
      cancelButtonRef,
      firstInputRef
    )
    if (!scrollable) {
      fallback?.focus({ preventScroll: false })
      return
    }
    // Not mounted yet on a first open (the portal mounts after this render): onOpenAutoFocus
    // decides once it is. Mounted: a queued request, or a reopen while the last one fades out.
    if (contentRef.current) {
      focusScrollableStart(contentRef.current, titleRef.current, fallback)
    }
  }, [activeRequestId, initialFocus, scrollable])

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
        ref={contentRef}
        size="confirm"
        surface={options?.surface}
        scrollable={scrollable}
        className={options?.aboveMenus ? 'z-[80]' : undefined}
        overlayClassName={options?.aboveMenus ? 'z-[80]' : undefined}
        initialFocus={initialFocus === 'cancel' ? 'cancel' : undefined}
        onInteractOutside={(event) => {
          if (openingGesture === true) {
            event.preventDefault()
          }
        }}
        onCloseAutoFocus={(event) => {
          // Why: Radix returns focus only to a DialogTrigger, and a confirm has none, so it would
          // fall to the page body.
          const targets =
            typeof returnFocus === 'object'
              ? [returnFocus.launcher, ...returnFocus.fallbacks()]
              : [openerRef.current]
          openerRef.current = null
          if (returnFocus && focusFirstAvailable(targets)) {
            event.preventDefault()
          }
        }}
        onOpenAutoFocus={(event) => {
          if (scrollable && contentRef.current) {
            event.preventDefault()
            focusScrollableStart(
              contentRef.current,
              titleRef.current,
              pickInitialFocus(initialFocus, confirmButtonRef, cancelButtonRef, firstInputRef)
            )
          } else if (activeRequest?.options.initialFocus === 'confirm') {
            event.preventDefault()
            confirmButtonRef.current?.focus({ preventScroll: false })
          }
        }}
      >
        {options?.media ? (
          <div className="flex min-w-0 items-center gap-3">
            {options.media}
            <ConfirmationHeader
              options={options}
              className="min-w-0 flex-1"
              titleRef={scrollable ? titleRef : undefined}
            />
          </div>
        ) : (
          <ConfirmationHeader options={options} titleRef={scrollable ? titleRef : undefined} />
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
