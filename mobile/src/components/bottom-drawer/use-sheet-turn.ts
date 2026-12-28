import { useLayoutEffect, useState } from 'react'

// 600 ms after the last sheet, so a quick second tap on it finds no button of the next one.
// Shared: on Home the last one may be another computer's.
let quietUntil = 0

/** `sheet`, which opens by itself, or null while it waits: for `busy`, then for the pause. Once open it stays. */
export function useSheetTurn<T>(sheet: T | null, busy: boolean): T | null {
  const [turn, setTurn] = useState<T | null>(null)
  const shown = turn !== null && turn === sheet
  useLayoutEffect(() => {
    if (shown || busy) {
      // Null takes back an opening not drawn yet: a menu opened in that moment holds it.
      setTurn(shown ? sheet : null)
      return () => {
        quietUntil = Date.now() + 600
      }
    }
    const pause = sheet === null ? 0 : quietUntil - Date.now()
    if (pause <= 0) {
      setTurn(sheet)
      return
    }
    const timer = setTimeout(() => setTurn(sheet), pause)
    return () => clearTimeout(timer)
  }, [busy, sheet, shown])
  return shown ? sheet : null
}
