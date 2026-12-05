import { toast } from 'sonner'

// Why: sonner's 4s default hides Try it / Switch back before users reach them; hover still pauses.
export const PLUGIN_ACTION_TOAST_DURATION_MS = 10_000

const THEME_APPLIED_TOAST_DURATION_MS = 8_000
const THEME_APPLIED_TOAST_IN_USE_RETRY_MS = 1_000
const TOASTER_SELECTOR = '[data-sonner-toaster]'

type ThemeAppliedToast = {
  id: string | number
  timer?: ReturnType<typeof setTimeout>
  onVisible?: () => void
}
let themeAppliedToast: ThemeAppliedToast | null = null

function clearThemeAppliedToast(id: string | number): void {
  if (themeAppliedToast?.id !== id) {
    return
  }
  clearTimeout(themeAppliedToast.timer)
  if (themeAppliedToast.onVisible) {
    document.removeEventListener('visibilitychange', themeAppliedToast.onVisible)
  }
  themeAppliedToast = null
}

function armThemeAppliedToastClose(entry: ThemeAppliedToast, delayMs: number): void {
  entry.timer = setTimeout(() => {
    if (themeAppliedToast !== entry) {
      return
    }
    if (document.hidden) {
      entry.onVisible = () => {
        if (!document.hidden) {
          document.removeEventListener('visibilitychange', entry.onVisible!)
          entry.onVisible = undefined
          armThemeAppliedToastClose(entry, THEME_APPLIED_TOAST_IN_USE_RETRY_MS)
        }
      }
      document.addEventListener('visibilitychange', entry.onVisible)
      return
    }
    // Why: a keyboard-focused or pressed Switch back must not vanish mid-use.
    if (
      document.activeElement?.closest(TOASTER_SELECTOR) ||
      document.querySelector(`${TOASTER_SELECTOR}:active`)
    ) {
      armThemeAppliedToastClose(entry, THEME_APPLIED_TOAST_IN_USE_RETRY_MS)
      return
    }
    clearThemeAppliedToast(entry.id)
    toast.dismiss(entry.id)
  }, delayMs)
}

/** "Now using <theme>": each switch replaces the last one and restarts its 8s. */
export function showThemeAppliedToast(
  message: string,
  action: { label: string; onClick: () => void }
): void {
  if (themeAppliedToast) {
    const previous = themeAppliedToast.id
    clearThemeAppliedToast(previous)
    toast.dismiss(previous)
  }
  const id = toast.success(message, {
    duration: THEME_APPLIED_TOAST_DURATION_MS,
    action: {
      label: action.label,
      onClick: () => {
        clearThemeAppliedToast(id)
        action.onClick()
      }
    },
    onDismiss: (closed) => clearThemeAppliedToast(closed.id),
    onAutoClose: (closed) => clearThemeAppliedToast(closed.id)
  })
  themeAppliedToast = { id }
  // Why: sonner pauses while the cursor merely rests on the toaster, where the apply click leaves it.
  armThemeAppliedToastClose(themeAppliedToast, THEME_APPLIED_TOAST_DURATION_MS)
}
