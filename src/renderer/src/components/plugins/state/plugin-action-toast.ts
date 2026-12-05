import { toast } from 'sonner'

// Why: sonner's 4s default hides Try it / Switch back before users reach them; hover still pauses.
export const PLUGIN_ACTION_TOAST_DURATION_MS = 10_000

const THEME_APPLIED_TOAST_DURATION_MS = 8_000
let themeAppliedToast: { id: string | number; timer: ReturnType<typeof setTimeout> } | null = null

function clearThemeAppliedToast(id: string | number): void {
  if (themeAppliedToast?.id === id) {
    clearTimeout(themeAppliedToast.timer)
    themeAppliedToast = null
  }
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
    action,
    onDismiss: (closed) => clearThemeAppliedToast(closed.id),
    onAutoClose: (closed) => clearThemeAppliedToast(closed.id)
  })
  // Why: sonner pauses while the cursor rests on the toaster, which is where the apply click leaves it.
  const timer = setTimeout(() => {
    clearThemeAppliedToast(id)
    toast.dismiss(id)
  }, THEME_APPLIED_TOAST_DURATION_MS)
  themeAppliedToast = { id, timer }
}
