import { useSyncExternalStore } from 'react'

export type NativeChatTextDirection = 'auto' | 'ltr' | 'rtl'

let current: NativeChatTextDirection = 'auto'
const listeners = new Set<() => void>()

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function setDirection(next: NativeChatTextDirection): void {
  current = next
  listeners.forEach((listener) => listener())
}

/** One shared choice for every composer in this window. */
export function useNativeChatTextDirection(): [
  NativeChatTextDirection,
  (next: NativeChatTextDirection) => void
] {
  return [useSyncExternalStore(subscribe, () => current), setDirection]
}
