/**
 * Reports where a focused credential field sits so Orca can anchor its dropdown, and hides the
 * dropdown the moment that position could be stale (blur, scroll, resize).
 */
import type {
  BrowserPasswordFieldRole,
  BrowserPasswordGuestFieldBlurred,
  BrowserPasswordGuestFieldFocused
} from '#shared/browser/passwords/browser-passwords-types'
import { PRELOAD_BROWSER_PASSWORDS_GUEST_CHANNELS } from './browser-password-guest-channels'
import type { BrowserPasswordGuestPort } from './browser-password-guest-port'
import {
  fieldRoleOf,
  inputFromEvent,
  type BrowserPasswordFormScanner
} from './browser-password-form-scan'

type BrowserPasswordFocusTracker = {
  onFocusIn: (event: Event) => void
  onFocusOut: (event: Event) => void
  onClick: (event: Event) => void
  /** Hides the dropdown: the fill moved focus, to `input`, while focus reports were muted. */
  onFilled: (input: HTMLInputElement | null) => void
}

type FocusTrackerContext = {
  port: BrowserPasswordGuestPort
  scanner: BrowserPasswordFormScanner
  tokenFor: (input: HTMLInputElement, pickerOnly?: boolean) => string
  /** True while the detector itself moves focus during a fill. */
  isMuted: () => boolean
}

// Why: focusing an off-screen field scrolls it into view; that scroll repositions, not hides.
const FOCUS_SCROLL_GRACE_MS = 250
const VIEWPORT_LISTENER_OPTIONS = { capture: true, passive: true } as const

type FocusedField = {
  input: HTMLInputElement
  fieldToken: string
  formSignature: string
  role: BrowserPasswordFieldRole
  focusedAt: number
}

function isClickTargetingInput(event: Event, input: HTMLInputElement): boolean {
  const path = event.composedPath()
  if (path.includes(input)) {
    return true
  }
  const labels = input.labels
  return labels !== null && Array.from(labels).some((label) => path.includes(label))
}

export function createBrowserPasswordFocusTracker(
  context: FocusTrackerContext
): BrowserPasswordFocusTracker {
  let focused: FocusedField | null = null
  // The field a fill left focused while Orca had the keyboard. Its focus event comes when the page gets the
  // keyboard back and asks for nothing; a click on it does.
  let filled: HTMLInputElement | null = null

  const sendFocused = (field: FocusedField): void => {
    const box = field.input.getBoundingClientRect()
    const payload: BrowserPasswordGuestFieldFocused = {
      fieldToken: field.fieldToken,
      formSignature: field.formSignature,
      role: field.role,
      rect: { x: box.x, y: box.y, width: box.width, height: box.height },
      viewportWidth: window.innerWidth
    }
    context.port.send(PRELOAD_BROWSER_PASSWORDS_GUEST_CHANNELS.fieldFocused, payload)
  }

  const clear = (reason?: 'focusout'): void => {
    if (!focused) {
      return
    }
    const payload: BrowserPasswordGuestFieldBlurred = {
      fieldToken: focused.fieldToken,
      ...(reason ? { reason } : {})
    }
    if (reason === 'focusout') {
      // Keep viewport invalidation for Orca's picker, but never republish this blurred field.
      focused.focusedAt = Number.NEGATIVE_INFINITY
    } else {
      focused = null
      window.removeEventListener('scroll', onViewportChange, VIEWPORT_LISTENER_OPTIONS)
      window.removeEventListener('resize', onViewportChange, VIEWPORT_LISTENER_OPTIONS)
    }
    context.port.send(PRELOAD_BROWSER_PASSWORDS_GUEST_CHANNELS.fieldBlurred, payload)
  }

  function onViewportChange(): void {
    if (focused && Date.now() - focused.focusedAt < FOCUS_SCROLL_GRACE_MS) {
      sendFocused(focused)
      return
    }
    clear()
  }

  const reportFocus = (input: HTMLInputElement | null): void => {
    filled = null
    const form = input ? context.scanner.scanFormOf(input, 'picker') : null
    const role = input && form ? fieldRoleOf(form, input) : null
    // Saved logins would be the wrong offer on a form that creates an account.
    if (!input || !form || !role || form.parsed.kind === 'signup') {
      clear()
      return
    }
    if (focused && focused.input !== input) {
      clear()
    }
    if (!focused) {
      window.addEventListener('scroll', onViewportChange, VIEWPORT_LISTENER_OPTIONS)
      window.addEventListener('resize', onViewportChange, VIEWPORT_LISTENER_OPTIONS)
    }
    focused = {
      input,
      fieldToken: context.tokenFor(input, form.parsed.pickerOnly),
      formSignature: form.signature,
      role,
      focusedAt: Date.now()
    }
    sendFocused(focused)
  }

  return {
    onFocusIn(event) {
      if (!event.isTrusted || context.isMuted()) {
        return
      }
      const input = inputFromEvent(event)
      if (!input || input !== filled) {
        reportFocus(input)
      }
    },
    onClick(event) {
      if (!event.isTrusted) {
        return
      }
      if (filled && inputFromEvent(event) === filled) {
        reportFocus(filled)
        return
      }
      if (
        focused &&
        !Number.isFinite(focused.focusedAt) &&
        !isClickTargetingInput(event, focused.input)
      ) {
        clear()
      }
    },
    onFocusOut(event) {
      // Why no trust check: hiding the dropdown is always safe, whoever asks.
      if (!context.isMuted() && focused && inputFromEvent(event) === focused.input) {
        clear('focusout')
      }
    },
    onFilled(input) {
      filled = document.hasFocus() ? null : input
      clear()
    }
  }
}
