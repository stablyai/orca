import { useCallback } from 'react'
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

/** What an agent row's button does: close the agent, mark it done, or show why that is unavailable. */
export type RowDismissKind = 'dismiss' | 'archive' | 'running' | 'none'

/** Takes an agent's row away; its thread then stays out of the closed ones while the agent keeps running. */
export function dismissAgent(paneKey: string): void {
  appStoreActions.dropAgentStatus(paneKey, {
    dismissedThread: useUnifiedThreads.getState().records.get(paneKey)?.key
  })
}

export function useRowArchive(
  paneKey: string,
  isWorker = false
): {
  dismissAs: RowDismissKind
  onArchive?: (paneKey: string) => void
} {
  const unified = useAppStoreKey(
    'settings',
    (settings) => settings?.experimentalUnifiedSidebar === true
  )
  const select = useShallow((state: UnifiedThreads) => {
    const pane = state.threadPanes.get(paneKey)
    return unified && pane && state.actions
      ? { pane, archive: state.actions.archive, projection: state.projection }
      : null
  })
  const target = useAppViewExternalStore(
    unified ? subscribeArchiveTargets : subscribeToNothing,
    () => select(useUnifiedThreads.getState())
  )
  const archive = target?.archive
  const onArchive = useCallback((key: string) => archive?.(key, { undoToast: true }), [archive])
  const running = useThreadRunning(target?.pane === 'open' ? target.projection : null, paneKey)
  if (!target) {
    // A missing or ambiguous thread must never turn Done into Close. A worker never is a thread.
    return { dismissAs: unified && !isWorker ? 'none' : 'dismiss' }
  }
  if (target.pane === 'closing') {
    return { dismissAs: 'none' }
  }
  return { dismissAs: running || target.pane === 'waiting' ? 'running' : 'archive', onArchive }
}
