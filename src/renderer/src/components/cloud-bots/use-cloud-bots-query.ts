// One C1 read kept fresh while a page shows it. A failed refresh keeps the last answer on screen.
import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  CloudBotsFailure,
  RendererCloudBotsOp,
  CloudBotsParams,
  CloudBotsValue
} from '../../../../shared/cloud-bots-ipc/cloud-bots-ipc-contract'
import { useAppStore } from '@/store'
import { cloudBotsCall } from './cloud-bots-call'

export type CloudBotsQuery<T> =
  | { state: 'loading'; reload: () => void }
  | { state: 'ready'; value: T; refreshing: boolean; reload: () => void }
  | { state: 'error'; failure: CloudBotsFailure; reload: () => void }

/** What the last read answered, for which params, and when to read again. */
type Answer<T> = {
  key: string
  value: T | null
  failure: CloudBotsFailure | null
  /** Bumped per answer, so the same delay still re-arms the timer. */
  seq: number
  nextMs: number | undefined
}

const FAILED_RETRY_MS = 15_000

export function useCloudBotsQuery<K extends RendererCloudBotsOp>(
  op: K,
  params: CloudBotsParams<K> | null,
  /** Re-read on this period while mounted; omitted, only on `reload`. */
  intervalMs?: number | ((value: CloudBotsValue<K>) => number | undefined)
): CloudBotsQuery<CloudBotsValue<K>> {
  type T = CloudBotsValue<K>
  // The account and team are part of the key: after a switch, the last team's answers never show.
  const identity = useAppStore((state) => {
    const cloud = state.orcaProfileAuthStatus?.cloud
    return `${cloud?.userId ?? ''}/${cloud?.activeOrgId ?? ''}`
  })
  const paramsJson = params === null ? null : JSON.stringify(params)
  const key = paramsJson === null ? '' : `${identity}|${op}:${paramsJson}`
  const [answer, setAnswer] = useState<Answer<T> | null>(null)
  const [loading, setLoading] = useState(false)
  const [tick, setTick] = useState(0)
  // The period may be a fresh function each render; the read uses the latest one when it answers.
  const intervalRef = useRef(intervalMs)
  useEffect(() => {
    intervalRef.current = intervalMs
  })

  useEffect(() => {
    if (paramsJson === null) {
      return
    }
    // The params the key was made from: equal by value to this render's.
    const current: CloudBotsParams<K> = JSON.parse(paramsJson)
    let live = true
    setLoading(true)
    void cloudBotsCall(op, current).then((result) => {
      if (!live) {
        return
      }
      setLoading(false)
      const every = intervalRef.current
      setAnswer((previous) => {
        const same = previous?.key === key ? previous : null
        return {
          key,
          value: result.ok ? result.value : (same?.value ?? null),
          failure: result.ok ? null : result.error,
          seq: (previous?.seq ?? 0) + 1,
          nextMs:
            typeof every === 'function'
              ? result.ok
                ? every(result.value)
                : FAILED_RETRY_MS
              : every
        }
      })
    })
    return () => {
      live = false
    }
  }, [op, key, paramsJson, tick])

  const seq = answer?.key === key ? answer.seq : 0
  const nextMs = answer?.key === key ? answer.nextMs : undefined
  useEffect(() => {
    if (nextMs === undefined) {
      return
    }
    const timer = setTimeout(() => setTick((n) => n + 1), nextMs)
    return () => clearTimeout(timer)
  }, [seq, nextMs])

  const reload = useCallback(() => setTick((n) => n + 1), [])
  // An answer for other params never shows: the new params read as loading until they answer.
  const mine = answer?.key === key ? answer : null
  if (mine?.value != null) {
    return { state: 'ready', value: mine.value, refreshing: loading, reload }
  }
  if (mine?.failure) {
    return { state: 'error', failure: mine.failure, reload }
  }
  return { state: 'loading', reload }
}
