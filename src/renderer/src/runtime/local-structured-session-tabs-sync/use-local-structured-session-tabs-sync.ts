import { useEffect } from 'react'
import { useAppStore } from '../../store/index'
import { startLocalStructuredSessionTabsSync } from './subscription'
import { useLocalStructuredAgentSessionsHeld } from '../native-chat/local-sessions/local-structured-chats'

/** Mirrors this machine's structured chats once the host holds any, whatever the new-launch setting says. */
export function useLocalStructuredSessionTabsSync(): void {
  const ready = useAppStore(
    (state) => state.workspaceSessionReady && state.terminalStartupRestorationReady
  )
  const held = useLocalStructuredAgentSessionsHeld()
  useEffect(() => {
    if (!ready || !held) {
      return
    }
    let disposed = false
    let unsubscribe = (): void => {}
    void startLocalStructuredSessionTabsSync({
      isDisposed: () => disposed,
      setUnsubscribe: (next) => {
        unsubscribe = next
      }
    }).catch((error) => console.warn('[structured-session-tabs] sync failed', error))
    return () => {
      disposed = true
      unsubscribe()
    }
  }, [held, ready])
}
