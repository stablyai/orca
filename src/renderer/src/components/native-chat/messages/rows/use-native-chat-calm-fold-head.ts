import { useEffect, useRef, useState } from 'react'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'

/** The fold row changes at most this often during a burst; the newest state always lands. */
export const NATIVE_CHAT_BOT_FOLD_CALM_MS = 1500
type FoldHead = {
  count: number
  newest: NativeChatMessage
  previous?: NativeChatMessage
  revision: number
}

/** The first head starts the calm interval. Later arrivals replace the value at its next deadline. */
export function useNativeChatCalmFoldHead(
  count: number,
  newest: NativeChatMessage,
  calmMs = NATIVE_CHAT_BOT_FOLD_CALM_MS
): FoldHead {
  const [shown, setShown] = useState<FoldHead>({ count, newest, revision: 0 })
  const changedAt = useRef<number | undefined>(undefined)
  const pending = shown.count !== count || shown.newest !== newest
  useEffect(() => {
    const calmFrom = changedAt.current ?? Date.now()
    changedAt.current = calmFrom
    if (!pending) {
      return undefined
    }
    // The deadline is fixed by the last change, so later arrivals only replace what lands then.
    const timer = setTimeout(
      () => {
        changedAt.current = Date.now()
        setShown((current) => ({
          count,
          newest,
          previous: current.newest,
          revision: current.revision + 1
        }))
      },
      Math.max(0, calmFrom + calmMs - Date.now())
    )
    return () => clearTimeout(timer)
  }, [pending, count, newest, calmMs])
  return shown
}
