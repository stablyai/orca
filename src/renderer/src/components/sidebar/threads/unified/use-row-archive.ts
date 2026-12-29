import { showsThreadListOnly } from '#shared/settings/unified-sidebar-view'
import { appStoreActions } from '@/store/actions'
import { useShallow } from '@/store/shallow'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useThreadRunning } from './use-thread-running'
import { subscribeToNothing } from '#shared/collections/subscribe-to-nothing'
import { useAppViewExternalStore } from '@/store/retained-views/app-state-view'
import {
  subscribeArchiveTargets,
  useUnifiedThreads,
  type UnifiedThreads
} from './unified-threads-store'

/** What an agent row's button does: close the agent, Mark as done, or nothing while the thread runs. */
export type RowDismissKind = 'dismiss' | 'archive' | 'none'

/** Takes an agent's row away; its thread then stays out of the closed ones while the agent keeps running. */
export function dismissAgent(paneKey: string): void {
  appStoreActions.dropAgentStatus(paneKey, {
    dismissedThread: useUnifiedThreads.getState().records.get(paneKey)?.key
  })
}

export function useRowArchive(paneKey: string): {
  dismissAs: RowDismissKind
  onArchive?: (paneKey: string) => void
} {
  // Workspaces mode has no Archived view, so card hover closes the agent as its tab does.
  const threadListOnly = useAppStoreKey('settings', showsThreadListOnly)
  const select = useShallow((state: UnifiedThreads) =>
    threadListOnly && state.threadPanes.has(paneKey) && state.actions
      ? { archive: state.actions.archive, projection: state.projection }
      : null
  )
  const target = useAppViewExternalStore(
    threadListOnly ? subscribeArchiveTargets : subscribeToNothing,
    () => select(useUnifiedThreads.getState())
  )
  const archive = target?.archive
  const running = useThreadRunning(target?.projection ?? null, paneKey)
  if (!archive) {
    return { dismissAs: 'dismiss' }
  }
  return running ? { dismissAs: 'none' } : { dismissAs: 'archive', onArchive: archive }
}
