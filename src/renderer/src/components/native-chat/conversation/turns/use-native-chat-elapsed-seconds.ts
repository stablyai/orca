import { useCallback, useState, useSyncExternalStore } from 'react'
import { subscribeWholeSeconds } from '@/lib/window-activity/whole-second-clock'
import { nativeChatElapsedSeconds } from '../../../../../../shared/native-chat/transcript/turns/native-chat-turn-status'

const NOT_COUNTING = (): (() => void) => () => {}

/** Whole seconds since `startedAt`, each shown for its own full second; 0 while not `counting`. */
export function useNativeChatElapsedSeconds(startedAt: number | null, counting: boolean): number {
  // Retain the mount epoch until the first host turn stamp arrives.
  const [mountedAt] = useState(() => Date.now())
  const start = startedAt ?? mountedAt
  const subscribe = useCallback(
    (notify: () => void) => subscribeWholeSeconds(start, notify),
    [start]
  )
  const read = (): number =>
    counting ? nativeChatElapsedSeconds(startedAt, mountedAt, Date.now()) : 0
  return useSyncExternalStore(counting ? subscribe : NOT_COUNTING, read, read)
}
