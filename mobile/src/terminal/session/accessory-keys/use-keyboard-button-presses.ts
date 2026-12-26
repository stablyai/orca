import { useCallback, useEffect, useMemo, useRef } from 'react'

/**
 * The phone bar's held keys are <button>s on the page. A keyboard press sends at keydown and repeats
 * until release, but the button also clicks: on Enter's keydown and each auto-repeat, or after
 * Space's keyup. This tracks keyboard presses so those clicks send nothing. Each press has its own
 * token, so a late release can't end a newer press of the same key; pending releases end on unmount.
 */
export function useKeyboardButtonPresses() {
  const pressesRef = useRef(new Map<string, number>())
  const timersRef = useRef(new Set<ReturnType<typeof setTimeout>>())
  const tokenRef = useRef(0)
  useEffect(() => {
    const presses = pressesRef.current
    const timers = timersRef.current
    return () => {
      for (const timer of timers) {
        clearTimeout(timer)
      }
      timers.clear()
      presses.clear()
    }
  }, [])
  // Stable, so an effect can depend on it: a key that unmounts mid-press never gets its release.
  const end = useCallback((id: string) => {
    pressesRef.current.delete(id)
  }, [])
  // Stable too, so a hook holding it can hand out stable callbacks.
  return useMemo(
    () => ({
      end,
      start: (id: string) => {
        tokenRef.current += 1
        pressesRef.current.set(id, tokenRef.current)
      },
      isActive: (id: string) => pressesRef.current.has(id),
      /** Keeps the press until Space's trailing click, dispatched right after its keyup, has landed. */
      release: (id: string) => {
        const token = pressesRef.current.get(id)
        if (token === undefined) {
          return
        }
        const timer = setTimeout(() => {
          timersRef.current.delete(timer)
          if (pressesRef.current.get(id) === token) {
            pressesRef.current.delete(id)
          }
        }, 0)
        timersRef.current.add(timer)
      }
    }),
    [end]
  )
}
