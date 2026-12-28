import { useEffect, useId, useLayoutEffect, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { Collapse } from './collapse'

const FIELD_ERROR_CLOSE_MS = 200

export function useSubmitAttempt(
  open = true
): [boolean, React.Dispatch<React.SetStateAction<boolean>>] {
  const [attempted, setAttempted] = useState(false)
  if (!open && attempted) {
    setAttempted(false)
  }
  return [attempted, setAttempted]
}

export function useFieldError(
  error: boolean | string | null,
  className = 'text-xs text-destructive'
) {
  const id = useId()
  const t = useTranslate()
  const message = error
    ? error === true
      ? t('forms.required', 'This field is required.')
      : error
    : null
  const open = Boolean(message)
  const [present, setPresent] = useState(open)
  const [expanded, setExpanded] = useState(open)
  const [renderedMessage, setRenderedMessage] = useState(message)

  if (message && message !== renderedMessage) {
    setRenderedMessage(message)
  }
  if (open && !present) {
    setPresent(true)
  }
  if (!open && expanded) {
    setExpanded(false)
  }

  // Mount closed first so Radix Collapsible runs its open animation instead of suppressing mount animation.
  useLayoutEffect(() => {
    if (open && present && !expanded) {
      setExpanded(true)
    }
  }, [open, present, expanded])

  // Unmount once closed so idle fields never add empty nodes to space-y-* or flex-gap containers.
  useEffect(() => {
    if (open || !present) {
      return
    }
    const reducedMotion =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const timer = window.setTimeout(
      () => setPresent(false),
      reducedMotion ? 0 : FIELD_ERROR_CLOSE_MS
    )
    return () => window.clearTimeout(timer)
  }, [open, present])

  return {
    props: open ? ({ 'aria-invalid': true, 'aria-describedby': id } as const) : {},
    hint: present ? (
      <Collapse open={expanded}>
        <p id={open ? id : undefined} role={open ? 'alert' : undefined} className={className}>
          {renderedMessage}
        </p>
      </Collapse>
    ) : null
  }
}

export function useRequiredField(value: string, serverError?: string) {
  const missing = !value.trim()
  const [attempted, setAttempted] = useSubmitAttempt(missing)
  const field = useFieldError(serverError ?? (attempted && missing))
  return {
    ...field,
    validate: (): boolean => {
      setAttempted(missing)
      return !missing
    }
  }
}
