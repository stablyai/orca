import { toast } from 'sonner'

// Why: sonner's 4s default hides Try it / Switch back before users reach them; hover still pauses.
export const PLUGIN_ACTION_TOAST_DURATION_MS = 10_000

const THEME_APPLIED_TOAST_DURATION_MS = 8_000
const THEME_APPLIED_TOAST_IN_USE_RETRY_MS = 1_000

type ThemeAppliedToast = {
  id: string
  remainingMs: number
  startedAt: number
  timer?: ReturnType<typeof setTimeout>
  onVisibilityChange: () => void
}
let themeAppliedToast: ThemeAppliedToast | null = null
let themeAppliedToastSeq = 0

function clearThemeAppliedToast(id: string | number): void {
  if (themeAppliedToast?.id !== id) {
    return
  }
  clearTimeout(themeAppliedToast.timer)
  document.removeEventListener('visibilitychange', themeAppliedToast.onVisibilityChange)
  themeAppliedToast = null
}

function startThemeAppliedToastTimer(entry: ThemeAppliedToast): void {
  entry.startedAt = Date.now()
  entry.timer = setTimeout(() => {
    entry.timer = undefined
    if (themeAppliedToast !== entry) {
      return
    }
    // Why: a keyboard-focused or pressed Switch back must not vanish mid-use.
    const element = document.querySelector(`.${entry.id}`)
    if (element && (element.contains(document.activeElement) || element.matches(':active'))) {
      entry.remainingMs = THEME_APPLIED_TOAST_IN_USE_RETRY_MS
      startThemeAppliedToastTimer(entry)
      return
    }
    clearThemeAppliedToast(entry.id)
    toast.dismiss(entry.id)
  }, entry.remainingMs)
}

function pauseThemeAppliedToastTimer(entry: ThemeAppliedToast): void {
  clearTimeout(entry.timer)
  entry.timer = undefined
  entry.remainingMs = Math.max(0, entry.remainingMs - (Date.now() - entry.startedAt))
}

type ThemeAction = { label: string; onClick: () => void }

/** "Now using <theme>": each switch replaces the last one and restarts its 8s. */
export function showThemeAppliedToast(
  message: string,
  action: ThemeAction,
  hint?: { description: string; action: ThemeAction }
): void {
  if (themeAppliedToast) {
    const previous = themeAppliedToast.id
    clearThemeAppliedToast(previous)
    toast.dismiss(previous)
  }
  const id = `theme-applied-toast-${++themeAppliedToastSeq}`
  const closeAndRun = (button: ThemeAction): ThemeAction => ({
    label: button.label,
    onClick: () => {
      clearThemeAppliedToast(id)
      button.onClick()
    }
  })
  toast.success(message, {
    id,
    // Why: this module owns the close; sonner pauses on hover, where the apply click leaves the cursor.
    duration: Infinity,
    className: id,
    description: hint?.description,
    cancel: hint ? closeAndRun(action) : undefined,
    action: closeAndRun(hint?.action ?? action),
    onDismiss: (closed) => clearThemeAppliedToast(closed.id)
  })
  const entry: ThemeAppliedToast = {
    id,
    remainingMs: THEME_APPLIED_TOAST_DURATION_MS,
    startedAt: 0,
    onVisibilityChange: () => {
      if (document.hidden) {
        if (entry.timer !== undefined) {
          pauseThemeAppliedToastTimer(entry)
        }
      } else if (entry.timer === undefined) {
        startThemeAppliedToastTimer(entry)
      }
    }
  }
  themeAppliedToast = entry
  document.addEventListener('visibilitychange', entry.onVisibilityChange)
  if (!document.hidden) {
    startThemeAppliedToastTimer(entry)
  }
}
