import { useCallback, useEffect, useRef, useState } from 'react'
import {
  rearReading,
  validReading,
  type RearReading,
  type RearSource,
  type RearSummary
} from './rear-cache'
import { readRearCache, saveRearCache } from './rear-storage'

type Write = { at: number; content: string; status: 'pending' | 'saved' | 'failed' }

// The parent is keyed by pairing sessions. A live read (including an authoritative empty
// result) wins even if opening the encrypted store takes longer than the RPC.
export function useRearReadings(
  sources: readonly RearSource[],
  kind: RearSummary['kind'],
  now: number
) {
  const [readings, setReadings] = useState(() => new Map<string, RearReading | null>())
  const writes = useRef(new Map<string, Write>())
  useEffect(() => {
    const active = writes.current
    return () => active.clear()
  }, [])
  useEffect(() => {
    let cancelled = false
    for (const source of sources) {
      const id = source.hostId
      void readRearCache(source, kind)
        .then((value) => {
          if (cancelled || !value) {
            return
          }
          setReadings((current) => (current.has(id) ? current : new Map(current).set(id, value)))
        })
        .catch(() => undefined)
    }
    return () => {
      cancelled = true
    }
  }, [sources, kind])

  const remember = useCallback(
    (source: RearSource, at: number, summary: RearSummary | null) => {
      const next = summary && rearReading(source.session, at, summary)
      const value = next && validReading(next, Date.now()) ? next : null
      const content = JSON.stringify(value?.data ?? null)
      const prior = writes.current.get(source.session)
      // Mirror the device store's one-minute rewrite interval for unchanged responses.
      const repeat =
        prior?.content === content && (value === null || (at >= prior.at && at - prior.at < 60_000))
      if (repeat && prior.status !== 'failed') {
        return
      }
      if (!repeat) {
        setReadings((current) => new Map(current).set(source.hostId, value))
      }
      const entry: Write = { at, content, status: 'pending' }
      writes.current.set(source.session, entry)
      async function persist(retry: boolean) {
        if (writes.current.get(source.session) !== entry) {
          return
        }
        const saved = await saveRearCache(source, kind, value).catch(() => false)
        entry.status = saved ? 'saved' : 'failed'
        // A null reply may only arrive once. Never replay it over a newer reading.
        if (!saved && retry) {
          setTimeout(() => void persist(false), 2000)
        }
      }
      void persist(true)
    },
    [kind]
  )

  function last(source: RearSource) {
    const value = readings.get(source.hostId)
    // Reads validate the phone clock when they arrive. The display's last timer tick can
    // precede a valid response if the connection drops immediately after delivering it.
    return value && value.session === source.session && validReading(value, Math.max(now, value.at))
      ? value
      : null
  }
  return { last, remember }
}
