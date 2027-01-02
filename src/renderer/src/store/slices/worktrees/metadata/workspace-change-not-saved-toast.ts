import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'

export const workspaceChangeNotSavedText = (): string =>
  translate('sidebar.workspaceChangeNotSaved', "Couldn't save the change. Try again.")

/** One notice however many workspaces the change covered; the shared id collapses the rest. */
export function toastWorkspaceChangeNotSaved(): void {
  toast.error(workspaceChangeNotSavedText(), { id: 'workspace-change-not-saved' })
}

/** For writes nobody waits for: nothing else tells the user that the change was undone. */
export function toastFailedWorkspaceChange(result: { ok: boolean }): void {
  if (!result.ok) {
    toastWorkspaceChangeNotSaved()
  }
}
