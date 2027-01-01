import { useLayoutEffect, useRef, useState } from 'react'
import { currentFocusTarget, returnFocusFromBody } from '@/components/languages/focus-return'
import { useMountedRef } from '@/hooks/useMountedRef'

type Opener = {
  // WeakRef keeps window-lifetime hosts (e.g. AppRootSurfaces) from pinning detached DOM/fiber subtrees.
  element: WeakRef<HTMLElement> | null
  label: string | null
  allowFallback: boolean
}

type DialogFocusReturnOptions = {
  fallback?: () => HTMLElement | null
  /** Evaluated while connected so fallback eligibility survives opener unmount. */
  fallbackFor?: (opener: HTMLElement | null) => boolean
  matchLabel?: boolean
}

const labelOf = (element: HTMLElement | null | undefined): string | null =>
  element?.ariaLabel ?? (element instanceof HTMLButtonElement ? element.textContent : null)

function isFocusableOpener(element: HTMLElement | null | undefined): element is HTMLElement {
  if (!element?.isConnected || element.closest('[inert]') || element.matches(':disabled')) {
    return false
  }
  return typeof element.checkVisibility !== 'function'
    ? true
    : element.checkVisibility({ checkVisibilityCSS: true })
}

/** What has focus as the dialog opens; for a menu item, which closes with its menu, the menu's button (or context menu). */
function dialogOpener(
  hasFallback: boolean,
  fallbackFor?: (opener: HTMLElement | null) => boolean
): Opener {
  let element = currentFocusTarget()
  let hops = 0
  let menu = element?.closest('[role="menu"]') ?? null
  while (menu) {
    if (hops++ >= 6) {
      element = null
      break
    }
    const labelledBy = menu.getAttribute('aria-labelledby')
    if (!labelledBy) {
      const triggers = document.querySelectorAll<HTMLElement>(
        '[data-slot="context-menu-trigger"][data-state="open"]'
      )
      element = triggers.length === 1 ? triggers[0] : null
      break
    }
    const trigger = document.getElementById(labelledBy)
    if (!trigger || menu.contains(trigger)) {
      element = null
      break
    }
    element = trigger
    menu = element.closest('[role="menu"]')
  }
  return {
    element: element ? new WeakRef(element) : null,
    label: labelOf(element),
    allowFallback: hasFallback && (fallbackFor ? fallbackFor(element) : true)
  }
}

/** The Enter or Space that closed the dialog can still be held: only a new press may answer its opener. */
function ignoreHeldKeyUntilPressed(opener: HTMLElement): void {
  const done = new AbortController()
  const options = { capture: true, signal: done.signal }
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== 'Enter' && event.key !== ' ') {
      return
    }
    if (!event.repeat) {
      return done.abort()
    }
    event.preventDefault()
    event.stopPropagation()
  }
  opener.addEventListener('keydown', onKeyDown, options)
  opener.addEventListener('blur', () => done.abort(), options)
}

/** `onCloseAutoFocus` for a dialog without a trigger: back to its opener, if that is still there and nothing else took focus. */
export function useDialogFocusReturn(
  open: boolean,
  options?: DialogFocusReturnOptions
): (event?: Event) => void {
  const fallback = options?.fallback
  const fallbackFor = options?.fallbackFor
  const matchLabel = options?.matchLabel ?? true
  const mountedRef = useMountedRef()
  const openRef = useRef(open)
  useLayoutEffect(() => {
    openRef.current = open
  }, [open])

  // Read while rendering: by the dialog's own open event a menu item can already be gone.
  const [seen, setSeen] = useState<{ open: boolean; opener: Opener | null }>({
    open: false,
    opener: null
  })
  if (seen.open !== open) {
    setSeen({
      open,
      opener: open ? dialogOpener(Boolean(fallback), fallbackFor) : seen.opener
    })
  }
  return (event?: Event) => {
    event?.preventDefault()
    if (
      (event?.target instanceof HTMLElement && event.target.isConnected) ||
      (mountedRef.current && openRef.current)
    ) {
      return
    }
    // The dialog can turn its opener into another button, such as Generate into Stop.
    const opener = seen.opener?.element?.deref() ?? null
    const labelOk = !matchLabel || labelOf(opener) === seen.opener?.label
    let target = opener && labelOk && isFocusableOpener(opener) ? opener : null
    if (!target && seen.opener?.allowFallback) {
      const next = fallback?.() ?? null
      if (isFocusableOpener(next)) {
        target = next
      }
    }
    returnFocusFromBody(target)
    if (target && target === document.activeElement) {
      ignoreHeldKeyUntilPressed(target)
    }
  }
}
