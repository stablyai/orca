import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'

/** One notice however many workspaces the change covered; the shared id collapses the rest. */
export function toastWorkspaceChangeNotSaved(reason?: string): void {
  toast.error(
    translate('sidebar.workspaceChangeNotSaved', "Couldn't save the change. Try again."),
    {
      id: 'workspace-change-not-saved',
      description: reason
    }
  )
}

/** For writes nobody waits for: the row already shows the new value, so a failure must be said. */
export function toastFailedWorkspaceChange(
  result: { ok: true } | { ok: false; error: string }
): void {
  if (!result.ok) {
    toastWorkspaceChangeNotSaved(result.error)
  }
}
