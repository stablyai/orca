import { showsThreadListOnly } from '#shared/settings/unified-sidebar-view'
import { useShallow } from '@/store/shallow'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useThreadRunning } from './use-thread-running'
import { useUnifiedThreads } from './unified-threads-store'

/** What an agent row's Dismiss does: today's dismiss, Mark as done, or nothing while the thread runs. */
export type RowDismissKind = 'dismiss' | 'archive' | 'none'

export function useRowArchive(paneKey: string): {
  dismissAs: RowDismissKind
  onArchive?: (paneKey: string) => void
} {
  // Workspaces mode has no Archived view, so card hover keeps non-destructive Dismiss.
  const threadListOnly = useAppStoreKey('settings', showsThreadListOnly)
  const target = useUnifiedThreads(
    useShallow((state) =>
      threadListOnly && state.threadPanes.has(paneKey) && state.actions
        ? { archive: state.actions.archive, projection: state.projection }
        : null
    )
  )
  const archive = target?.archive
  const running = useThreadRunning(target?.projection ?? null, paneKey)
  if (!archive) {
    return { dismissAs: 'dismiss' }
  }
  return running ? { dismissAs: 'none' } : { dismissAs: 'archive', onArchive: archive }
}
