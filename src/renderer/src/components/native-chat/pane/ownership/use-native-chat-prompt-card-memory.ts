import { useLayoutEffect, useRef, useState } from 'react'

/** The prompt card's memory belongs to the shown occurrence. Hidden by an exit, a phone or a transcript read, it is
 *  kept for the card's return; ended or replaced while `settled` (this window can answer and the transcript is read),
 *  it is cleared, so the same question asked again starts clear. */
export function useNativeChatPromptCardMemory(
  occurrence: string | null,
  settled: boolean
): Map<string, unknown> {
  const [memory] = useState(() => new Map<string, unknown>())
  const ownerRef = useRef<string | null>(null)
  // Layout effect: clear before the new card's form saves its first state.
  useLayoutEffect(() => {
    if (settled && ownerRef.current !== occurrence) {
      ownerRef.current = occurrence
      memory.clear()
    }
  }, [settled, occurrence, memory])
  return memory
}
