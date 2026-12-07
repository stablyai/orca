import { useEffect, useRef, useState } from 'react'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'

/** The fold row changes at most this often during a burst; the newest state always lands. */
export const NATIVE_CHAT_BOT_FOLD_CALM_MS = 1500
type FoldHead<TExtra = undefined> = {
  count: number
  newest: NativeChatMessage
  previous?: NativeChatMessage
  revision: number
  extra?: TExtra
}

/** The first head starts the calm interval. Later arrivals replace the value at its next deadline. */
export function useNativeChatCalmFoldHead<TExtra = undefined>(
  count: number,
  newest: NativeChatMessage,
  calmMs = NATIVE_CHAT_BOT_FOLD_CALM_MS,
  extra?: TExtra
): FoldHead<TExtra> {
  const [shown, setShown] = useState<FoldHead<TExtra>>(() => ({
    count,
    newest,
    revision: 0,
    extra
  }))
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
          revision: current.revision + 1,
          extra
        }))
      },
      Math.max(0, calmFrom + calmMs - Date.now())
    )
    return () => clearTimeout(timer)
  }, [pending, count, newest, calmMs, extra])
  return shown
}
