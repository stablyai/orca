import { useEffect } from 'react'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { loadChunkWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { useLocalStructuredChatsInUse } from '../native-chat/local-sessions/local-structured-chats'

const loadSubscription = () => import('./subscription')

/** Mirrors this machine's structured chats whenever they can exist, whatever the chat setting says:
 *  the setting picks what new agents open as, and chats that already exist keep showing. */
export function useLocalStructuredSessionTabsSync(): void {
  const ready = useAppStoreFields(
    ['workspaceSessionReady', 'terminalStartupRestorationReady'],
    (state) => state.workspaceSessionReady && state.terminalStartupRestorationReady
  )
  const inUse = useLocalStructuredChatsInUse()
  useEffect(() => {
    if (!ready || !inUse) {
      return
    }
    let disposed = false
    let unsubscribe = (): void => {}
    void loadChunkWithRetry(loadSubscription, {
      reloadKey: 'local-structured-session-tabs-sync',
      canRecover: () => false
    })
      .then(({ startLocalStructuredSessionTabsSync }) => {
        if (disposed) {
          return
        }
        return startLocalStructuredSessionTabsSync({
          isDisposed: () => disposed,
          setUnsubscribe: (next) => {
            unsubscribe = next
          }
        })
      })
      .catch((error) => console.warn('[structured-session-tabs] sync failed', error))
    return () => {
      disposed = true
      unsubscribe()
    }
  }, [inUse, ready])
}
