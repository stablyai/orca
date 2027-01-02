import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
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
  /** The line fading out; set only while the new line fades in. */
  previousLine?: string
  revision: number
}

/** React has no `onAnimationCancel`, so both endings are heard on the element itself. */
function whenFadeSettles(element: HTMLElement | null, settle: () => void): () => void {
  element?.addEventListener('animationend', settle)
  element?.addEventListener('animationcancel', settle)
  return () => {
    element?.removeEventListener('animationend', settle)
    element?.removeEventListener('animationcancel', settle)
  }
}

/** The first head starts the calm interval. Later arrivals replace the value at its next deadline. */
export function useNativeChatCalmFoldHead(
  count: number,
  newest: NativeChatMessage,
  marks: readonly NativeChatBotFoldMark[],
  lineOf: (message: NativeChatMessage) => string
): {
  head: FoldHead
  countRef: React.RefCallback<HTMLElement>
  lineRef: React.RefCallback<HTMLElement>
} {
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
        const fades = !window.matchMedia('(prefers-reduced-motion: reduce)').matches
        setShown((current) => {
          const line = lineOf(current.newest)
          return {
            count,
            countChanged: fades && current.count !== count,
            newest,
            marks,
            previousLine: fades && line !== lineOf(newest) ? line : undefined,
            revision: current.revision + 1
          }
        })
      },
      Math.max(0, calmFrom + NATIVE_CHAT_BOT_FOLD_CALM_MS - Date.now())
    )
    return () => clearTimeout(timer)
  }, [pending, count, newest, marks, lineOf])
  const showLatestStill = useEffectEvent(() => {
    if (pending || shown.countChanged || shown.previousLine) {
      setShown({ ...shown, count, countChanged: false, newest, marks, previousLine: undefined })
    }
  })
  // Runs again, before paint, each time a hidden chat shows: nothing that landed or was cut off fades.
  useLayoutEffect(() => showLatestStill(), [])
  const countRef = useCallback(
    (element: HTMLElement | null) =>
      whenFadeSettles(element, () => setShown((current) => ({ ...current, countChanged: false }))),
    []
  )
  const lineRef = useCallback(
    (element: HTMLElement | null) =>
      whenFadeSettles(element, () =>
        setShown((current) => ({ ...current, previousLine: undefined }))
      ),
    []
  )
  return { head: shown, countRef, lineRef }
}
