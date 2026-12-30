import { useCallback, useRef, useState } from 'react'

/** Switches that move with the tap: each shows what was asked for until its write settles, then what
 *  the computer holds, so a refused one slides back. A switch's writes go one at a time, and only its
 *  last tap follows the one already out. */
export function useOptimisticSwitches(): {
  valueOf: (key: string, saved: boolean) => boolean
  /** `write` reports its own failure. */
  flip: (key: string, value: boolean, write: () => Promise<unknown>) => void
} {
  const [asked, setAsked] = useState<ReadonlyMap<string, boolean>>(new Map())
  const waiting = useRef(new Map<string, (() => Promise<unknown>) | null>())
  const flip = useCallback((key: string, value: boolean, write: () => Promise<unknown>) => {
    setAsked((held) => new Map(held).set(key, value))
    const sending = waiting.current.has(key)
    waiting.current.set(key, write)
    if (sending) {
      return
    }
    const drain = async () => {
      for (let next = waiting.current.get(key); next; next = waiting.current.get(key)) {
        waiting.current.set(key, null)
        await next().catch(() => {})
      }
      waiting.current.delete(key)
      setAsked((held) => {
        const rest = new Map(held)
        rest.delete(key)
        return rest
      })
    }
    void drain()
  }, [])
  const valueOf = useCallback((key: string, saved: boolean) => asked.get(key) ?? saved, [asked])
  return { valueOf, flip }
}
