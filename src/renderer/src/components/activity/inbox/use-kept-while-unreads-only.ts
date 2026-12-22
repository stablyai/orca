// Rows opened while Unreads is on stay, drawn read, until you flip it or leave Activity: none jumps away mid-read.
import { useCallback, useState } from 'react'

const NO_KEYS: ReadonlySet<string> = new Set()

export function useKeptWhileUnreadsOnly(unreadsOnly: boolean) {
  const [keptWhileUnreadsOnly, setKept] = useState<ReadonlySet<string>>(NO_KEYS)
  const keepListed = useCallback(
    (keys: readonly string[]) => {
      if (!unreadsOnly || keys.length === 0) {
        return
      }
      setKept((previous) => new Set([...previous, ...keys]))
    },
    [unreadsOnly]
  )
  // Why: a pane's next turn reuses a cleared row's key, and must not inherit its keep.
  const forgetListed = useCallback((keys: readonly string[]) => {
    setKept((previous) =>
      keys.some((key) => previous.has(key))
        ? new Set([...previous].filter((key) => !keys.includes(key)))
        : previous
    )
  }, [])
  const resetKept = useCallback(() => setKept(NO_KEYS), [])
  return { keptWhileUnreadsOnly, keepListed, forgetListed, resetKept }
}
