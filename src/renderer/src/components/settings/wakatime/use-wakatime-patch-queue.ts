import { useEffect, useRef } from 'react'
import {
  normalizeWakaTimeSettings,
  type WakaTimeSettings
} from '../../../../../shared/wakatime/wakatime-types'

export function useWakaTimePatchQueue(
  hostKey: string,
  waka: WakaTimeSettings,
  updateWakaTime: (next: WakaTimeSettings) => Promise<boolean>
): (patch: Partial<WakaTimeSettings>) => Promise<boolean> {
  const hostKeyRef = useRef(hostKey)
  hostKeyRef.current = hostKey
  const wakaJson = JSON.stringify(waka)
  const latestWakaRef = useRef(waka)
  latestWakaRef.current = waka
  const confirmedWakaRef = useRef<WakaTimeSettings | null>(null)
  const rejectedWakaJsonRef = useRef<string | null>(null)
  const saveQueueRef = useRef<Promise<unknown>>(Promise.resolve())
  const inFlightSavesRef = useRef(0)

  useEffect(() => {
    confirmedWakaRef.current = null
    rejectedWakaJsonRef.current = null
  }, [hostKey])

  useEffect(() => {
    if (inFlightSavesRef.current === 0 && wakaJson !== rejectedWakaJsonRef.current) {
      confirmedWakaRef.current = null
      rejectedWakaJsonRef.current = null
    }
  }, [wakaJson])

  return (patch: Partial<WakaTimeSettings>): Promise<boolean> => {
    const attemptHostKey = hostKey
    if (inFlightSavesRef.current === 0 && confirmedWakaRef.current === null) {
      confirmedWakaRef.current = latestWakaRef.current
    }
    inFlightSavesRef.current += 1
    const run = async (): Promise<boolean> => {
      try {
        if (hostKeyRef.current !== attemptHostKey) {
          return false
        }
        const base = confirmedWakaRef.current ?? latestWakaRef.current
        const next = normalizeWakaTimeSettings({ ...base, ...patch }, base)
        const ok = await updateWakaTime(next)
        if (hostKeyRef.current === attemptHostKey) {
          if (ok) {
            confirmedWakaRef.current = next
            rejectedWakaJsonRef.current = null
          } else {
            rejectedWakaJsonRef.current = JSON.stringify(next)
          }
        }
        return ok
      } finally {
        inFlightSavesRef.current -= 1
      }
    }
    const resultPromise = saveQueueRef.current.then(run, run)
    saveQueueRef.current = resultPromise
    return resultPromise
  }
}
