import { showsThreadListOnly } from '#shared/settings/unified-sidebar-view'
import { useAppStoreKey, useAppStoreKeyWhen } from '@/store/use-app-store-keys'
import { isThreadRunning } from './thread-archive-rule'
import { useUnifiedThreads } from './unified-threads-store'

/** What an agent row's Dismiss does: today's dismiss, Mark as done, or nothing while the thread runs. */
export type RowDismissKind = 'dismiss' | 'archive' | 'none'

export function useRowArchive(paneKey: string): {
  dismissAs: RowDismissKind
  onArchive?: (paneKey: string) => void
} {
  // Workspaces mode has no Archived view, so card hover keeps non-destructive Dismiss.
  const threadListOnly = useAppStoreKey('settings', showsThreadListOnly)
  const isThread = useUnifiedThreads((state) => threadListOnly && state.threadPanes.has(paneKey))
  const archive = useUnifiedThreads((state) => state.actions?.archive)
  const running = useAppStoreKeyWhen(
    isThread,
    'agentStatusByPaneKey',
    (status) => isThreadRunning(status.projection, paneKey),
    false
  )
  if (!isThread || !archive) {
    return { dismissAs: 'dismiss' }
  }
  return running ? { dismissAs: 'none' } : { dismissAs: 'archive', onArchive: archive }
}
