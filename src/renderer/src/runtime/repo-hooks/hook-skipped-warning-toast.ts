import { toast } from 'sonner'

// Long enough to read the reason and reach the action; the workspace operation itself already finished.
export const HOOK_SKIPPED_WARNING_TOAST_MS = 15_000

export function showHookSkippedWarningToast(args: {
  message: string
  description?: string
  action?: {
    label: string
    onClick: () => void
  }
}): void {
  toast.warning(args.message, {
    duration: HOOK_SKIPPED_WARNING_TOAST_MS,
    ...(args.description ? { description: args.description } : {}),
    ...(args.action ? { action: args.action } : {})
  })
}
