import { useEffect, useRef } from 'react'

/** Calls `expire` for each of these ids once it has been here for `afterMs`; another one coming or going restarts none. */
export function useEachExpires(
  /** Joined by newlines, so an unchanged set is an unchanged value. */
  ids: string,
  afterMs: number,
  /** Keeps its identity. */
  expire: (id: string) => void
): void {
  const since = useRef<ReadonlyMap<string, number>>(new Map())
  useEffect(() => {
    const now = Date.now()
    since.current = new Map(
      ids
        .split('\n')
        .filter(Boolean)
        .map((id) => [id, since.current.get(id) ?? now])
    )
    const timers = [...since.current].map(([id, at]) =>
      setTimeout(() => expire(id), at + afterMs - now)
    )
    return () => timers.forEach(clearTimeout)
  }, [ids, afterMs, expire])
}
