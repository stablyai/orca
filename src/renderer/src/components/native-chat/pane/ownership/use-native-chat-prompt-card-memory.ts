import { useState } from 'react'

/** The prompt card's memory belongs to the shown occurrence. Hidden by an exit, a phone or a transcript read, it is
 *  kept for the card's return; ended or replaced while `settled` (this window can answer and the transcript is read),
 *  it is replaced, so the same question asked again starts clear. */
export function useNativeChatPromptCardMemory(
  occurrence: string | null,
  settled: boolean
): Map<string, unknown> {
  const [held, setHeld] = useState<{ owner: string | null; memory: Map<string, unknown> }>(() => ({
    owner: null,
    memory: new Map()
  }))
  // Chosen during render: the new card's form reads its saved answers in its first render, before any effect runs.
  if (settled && held.owner !== occurrence) {
    const next = { owner: occurrence, memory: new Map<string, unknown>() }
    setHeld(next)
    return next.memory
  }
  return held.memory
}
