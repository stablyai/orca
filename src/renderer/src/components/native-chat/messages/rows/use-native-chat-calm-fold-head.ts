import { useEffect, useRef, useState } from 'react'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import type { NativeChatBotUpdateMark } from '#shared/native-chat/transcript/bot-chat/native-chat-bot-update-line'

/** The fold row changes at most this often during a burst; the newest state always lands. */
const NATIVE_CHAT_BOT_FOLD_CALM_MS = 1500

export type NativeChatBotFoldMark = {
  kind: NativeChatBotUpdateMark
  message: NativeChatMessage
}

type FoldHead = {
  count: number
  /** Whether a live update just changed the number; false on mount and once its fade ends. */
  countChanged: boolean
  newest: NativeChatMessage
  marks: readonly NativeChatBotFoldMark[]
  previous?: NativeChatMessage
  revision: number
}

const NO_MARKS: readonly NativeChatBotFoldMark[] = []

/** The first head starts the calm interval. Later arrivals replace the value at its next deadline. */
export function useNativeChatCalmFoldHead(
  count: number,
  newest: NativeChatMessage,
  marks: readonly NativeChatBotFoldMark[] = NO_MARKS,
  calmMs = NATIVE_CHAT_BOT_FOLD_CALM_MS
): FoldHead & { clearCount: () => void; clearPrevious: () => void } {
  const [shown, setShown] = useState<FoldHead>({
    count,
    countChanged: false,
    newest,
    marks,
    revision: 0
  })
  const changedAt = useRef<number | undefined>(undefined)
  const pending =
    shown.count !== count ||
    shown.newest !== newest ||
    shown.marks.length !== marks.length ||
    shown.marks.some((entry, index) => entry.kind !== marks[index]?.kind)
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
          countChanged: current.count !== count,
          newest,
          marks,
          previous: current.newest,
          revision: current.revision + 1
        }))
      },
      Math.max(0, calmFrom + calmMs - Date.now())
    )
    return () => clearTimeout(timer)
  }, [pending, count, newest, marks, calmMs])
  // Hiding the chat restarts CSS animations when it shows again, so a cut-off fade is dropped.
  useEffect(
    () => () =>
      setShown((current) =>
        current.previous || current.countChanged
          ? { ...current, previous: undefined, countChanged: false }
          : current
      ),
    []
  )
  return {
    ...shown,
    clearCount: () => setShown((current) => ({ ...current, countChanged: false })),
    clearPrevious: () => setShown((current) => ({ ...current, previous: undefined }))
  }
}
