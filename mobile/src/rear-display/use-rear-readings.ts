import { useCallback, useEffect, useRef, useState } from 'react'
import { rearReading, validReading, type RearReading, type RearSummary } from './rear-cache'
import { readRearCache, saveRearCache, type RearSource } from './rear-storage'

// The parent is keyed by pairing sessions. A live read (including an authoritative empty
// result) wins even if opening the encrypted store takes longer than the RPC.
export function useRearReadings(
  sources: readonly RearSource[],
  kind: RearSummary['kind'],
  now: number
) {
  const [readings, setReadings] = useState(() => new Map<string, RearReading | null>())
  const committed = useRef(new Map<string, { at: number; content: string }>())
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
      const prior = committed.current.get(source.hostId)
      // Mirror the device store's one-minute rewrite interval for unchanged responses.
      if (
        prior?.content === content &&
        (value === null || (at >= prior.at && at - prior.at < 60_000))
      ) {
        return
      }
      committed.current.set(source.hostId, { at, content })
      setReadings((current) => new Map(current).set(source.hostId, value))
      void saveRearCache(source, kind, value).catch(() => undefined)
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
