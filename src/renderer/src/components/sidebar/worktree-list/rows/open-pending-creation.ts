import { appStoreActions } from '@/store/actions'

/** No real worktree exists yet; pending-creation activation owns the content loader. */
export function openPendingCreation(creationId: string): void {
  appStoreActions.leaveStartPage()
  appStoreActions.setActivePendingWorktreeCreation(creationId)
  appStoreActions.updatePendingWorktreeCreation(creationId, { loaderVisible: true })
  appStoreActions.setActiveView('terminal')
}
