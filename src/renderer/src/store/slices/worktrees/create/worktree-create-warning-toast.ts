import { createElement } from 'react'
import { toast } from 'sonner'
import { CreateWarningToastBody } from '@/components/sidebar/workspace-creation/create-warning/CreateWarningToastBody'
import { presentCreateWarning } from './workspace-create-warning-copy'

// Long enough to read a title, a fix, and decide to open the rest.
const TERMINAL_FAILURE_TOAST_MS = 15_000

/** The host's create warning in the user's language: a title and fix for a failed terminal, else its text. */
export function showWorktreeCreateWarningToast(
  result: { warning?: string; warningDetails?: unknown },
  worktreeId: string
): void {
  const presentation = presentCreateWarning(result)
  if (!presentation) {
    return
  }
  if (presentation.kind === 'text') {
    toast.warning(presentation.text)
    return
  }
  const { title, cause, extras, toggle } = presentation
  // One per workspace: a later warning for it replaces this one instead of stacking.
  const toastId = `workspace-create-warning:${worktreeId}`
  const render = (expanded: boolean, pinned: boolean): void => {
    toast.warning(title, {
      id: toastId,
      description:
        cause || toggle
          ? createElement(CreateWarningToastBody, {
              toastId,
              cause,
              extras,
              toggle,
              expanded,
              // Opening it pins the toast: Sonner pauses on hover, not on keyboard focus.
              onToggle: () => render(!expanded, true)
            })
          : undefined,
      duration: pinned ? Infinity : TERMINAL_FAILURE_TOAST_MS
    })
  }
  render(false, false)
}
