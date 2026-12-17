import { useEffect } from 'react'
import { useAppStoreFields } from '@/store/use-app-store-keys'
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
  useEffect(
    () => (ready && inUse ? connectLocalStructuredSessionTabs(loadSubscription) : undefined),
    [inUse, ready]
  )
}

// Once loaded the subscription owns reconnects. While waiting, only one retry can be armed.
export function connectLocalStructuredSessionTabs(load: typeof loadSubscription): () => void {
  let disposed = false
  let unsubscribe: (() => void) | undefined
  let delay = 250
  let retry: ReturnType<typeof setTimeout> | undefined
  const clearRetry = (): void => {
    clearTimeout(retry)
    window.removeEventListener('online', connect)
    window.removeEventListener('focus', connect)
  }
  function connect(): void {
    if (disposed) {
      return
    }
    clearRetry()
    void load().then(
      ({ startLocalStructuredSessionTabsSync }) => {
        if (!disposed) {
          void startLocalStructuredSessionTabsSync({
            isDisposed: () => disposed,
            setUnsubscribe: (next) => {
              unsubscribe = next
            }
          }).catch((error) => console.warn('[structured-session-tabs] sync failed', error))
        }
      },
      (error: unknown) => {
        if (disposed) {
          return
        }
        console.warn('[structured-session-tabs] failed to load sync', error)
        retry = setTimeout(connect, delay)
        delay = Math.min(delay * 2, 30_000)
        window.addEventListener('online', connect)
        window.addEventListener('focus', connect)
      }
    )
  }
  connect()
  return () => {
    disposed = true
    clearRetry()
    unsubscribe?.()
  }
}
