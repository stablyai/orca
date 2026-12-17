import { createContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import type { NativeChatLiveLine } from '../../../../../../shared/native-chat/transcript/row-content/native-chat-live-line'
import {
  nativeChatContentTail,
  nativeChatLiveLineIsGenericWorking,
  nativeChatRunEndsTurn,
  nativeChatTailRowKey,
  nativeChatTailShowsText
} from '../../../../../../shared/native-chat/tools/native-chat-live-step'

/** How long the turn must show nothing new before the generic line appears. */
const GENERIC_LINE_HOLD_MS = 1_500

/** The quiet trailing run says "Thinking" in its own header instead of a bottom line. */
export const NativeChatRunThinkingContext = createContext(false)

type Held = { key: string; inRun: boolean; chat: string }

/** The live line to draw. One slot ends the turn: a running call names itself, the generic line
 *  waits until the turn shows nothing new for a while, and once the slot shows it stays until
 *  reply text or a running call replaces it in the same commit. A quiet run between calls shows
 *  it in its header instead, so the next call takes it over in place. State changes only on edges. */
export function useNativeChatShownLiveLine(
  liveLine: NativeChatLiveLine | null,
  trailingRunLive: 'step' | 'gap' | null,
  messages: readonly NativeChatMessage[],
  transcriptKey: string
): { line: NativeChatLiveLine | null; runThinking: boolean } {
  const generic = useMemo(
    () => liveLine !== null && nativeChatLiveLineIsGenericWorking(liveLine),
    [liveLine]
  )
  const tail = nativeChatContentTail(messages)
  const quietKey =
    liveLine !== null && trailingRunLive !== 'step' ? nativeChatTailRowKey(tail) : null
  const runEndsTurn = trailingRunLive === 'gap' && nativeChatRunEndsTurn(messages)
  // The quiet stretch the slot shows for, and whether the run's header carries it.
  const [held, setHeld] = useState<Held | null>(null)
  const specific = liveLine !== null && !generic
  const [wasSpecific, setWasSpecific] = useState(false)
  let next = held?.chat === transcriptKey ? held : null
  if (specific !== wasSpecific) {
    setWasSpecific(specific)
    // A specific line (thinking, waiting) mounts the slot; the generic line takes it over in place.
    if (specific && quietKey !== null) {
      next = { key: quietKey, inRun: false, chat: transcriptKey }
    }
  }
  if (
    next !== null &&
    (quietKey === null || (next.key !== quietKey && nativeChatTailShowsText(tail)))
  ) {
    next = null
  }
  // Content after the run moves the line to the bottom; it never moves back into the header.
  if (next?.inRun && !runEndsTurn) {
    next = { ...next, inRun: false }
  }
  if (next !== held) {
    setHeld(next)
  }
  // Read at the timer edge, so a reasoning row that keeps the quiet key does not re-arm the wait.
  const runEndsTurnRef = useRef(runEndsTurn)
  useLayoutEffect(() => {
    runEndsTurnRef.current = runEndsTurn
  }, [runEndsTurn])
  useEffect(() => {
    if (quietKey === null) {
      return
    }
    const timer = setTimeout(
      () =>
        setHeld(
          (current) =>
            current ?? { key: quietKey, inRun: runEndsTurnRef.current, chat: transcriptKey }
        ),
      GENERIC_LINE_HOLD_MS
    )
    return () => clearTimeout(timer)
  }, [quietKey, transcriptKey])
  const runThinking = generic && next !== null && next.inRun
  return { line: (generic && next === null) || runThinking ? null : liveLine, runThinking }
}
