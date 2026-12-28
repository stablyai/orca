import { useLayoutEffect, useState } from 'react'

// Longer than a sheet takes to close, so a quick second tap finds no button of the next one.
const NEXT_SHEET_DELAY_MS = 600
// Shared: on Home the next sheet may belong to another computer.
let quietUntil = 0

/** Whose sheet shows: the one that is up stays until it leaves `waiting`; after a pause, the first there follows. */
export function useSheetTurn(waiting: readonly unknown[]): unknown {
  const [turn, setTurn] = useState<unknown>(null)
  const held = turn !== null && waiting.includes(turn)
  const next = held ? null : (waiting[0] ?? null)
  useLayoutEffect(() => {
    if (held) {
      return () => {
        quietUntil = Date.now() + NEXT_SHEET_DELAY_MS
      }
    }
    const pause = quietUntil - Date.now()
    if (pause <= 0) {
      setTurn(next)
      return
    }
    const timer = setTimeout(() => setTurn(next), pause)
    return () => clearTimeout(timer)
  }, [held, next])
  return held ? turn : null
}
