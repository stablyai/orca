import { useEffect, useLayoutEffect, useState, useSyncExternalStore, type RefObject } from 'react'
import {
  createNativeChatSignInVisibility,
  type NativeChatSignInVisibilitySnapshot,
  type NativeChatSignInVisibilityStore
} from './native-chat-sign-in-visibility'

export function useNativeChatSignInVisibilityStore(
  rootRef: RefObject<HTMLDivElement | null>,
  isVisible: boolean
): {
  store: NativeChatSignInVisibilityStore
  snapshot: NativeChatSignInVisibilitySnapshot
} {
  const [store] = useState(() => createNativeChatSignInVisibility())

  useEffect(() => {
    store.setVisible(isVisible)
  }, [store, isVisible])

  // Attach root synchronously on layout so child transcript row observers always see the root (F3).
  useLayoutEffect(() => {
    store.setRootElement(rootRef.current)
    return () => {
      store.setRootElement(null)
    }
  }, [store, rootRef])

  useEffect(() => () => store.dispose(), [store])

  const snapshot = useSyncExternalStore(store.subscribe, store.read, store.read)
  return { store, snapshot }
}
