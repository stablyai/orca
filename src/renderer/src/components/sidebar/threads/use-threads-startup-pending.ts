import { useAppStoreFields } from '@/store/use-app-store-keys'

/** A thread is listed only once its tab is restored and its workspace is known. */
export function useThreadsStartupPending(): boolean {
  return useAppStoreFields(
    ['workspaceSessionReady', 'startupWorktreeRefreshCompleted'],
    (state) => !state.workspaceSessionReady || !state.startupWorktreeRefreshCompleted
  )
}
