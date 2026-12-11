// One C1 read kept fresh while a page shows it. A failed refresh keeps the last answer on screen.
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type {
  CloudBotsFailure,
  RendererCloudBotsOp,
  CloudBotsParams,
  CloudBotsValue
} from '../../../../shared/cloud-bots-ipc/cloud-bots-ipc-contract'
import { useAppStore } from '@/store'
import {
  getWindowParkVisible,
  subscribeWindowParkVisibility
} from '@/lib/window-activity/window-park-visibility'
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
  answeredAt: number
}

const FAILED_RETRY_MS = 15_000
/** A return to the window re-reads at once unless the shown answer is younger than this. */
const RETURN_FRESH_MS = 2_000

const subscribeNothing = (): (() => void) => () => {}
const alwaysVisible = (): boolean => true

function subscribeReturn(onReturn: () => void): () => void {
  const onVisibility = (): void => {
    if (getWindowParkVisible()) {
      onReturn()
    }
  }
  window.addEventListener('focus', onReturn)
  document.addEventListener('visibilitychange', onVisibility)
  return () => {
    window.removeEventListener('focus', onReturn)
    document.removeEventListener('visibilitychange', onVisibility)
  }
}

export function useCloudBotsQuery<K extends RendererCloudBotsOp>(
  op: K,
  params: CloudBotsParams<K> | null,
  /** Re-read on this period while mounted; omitted, only on `reload`. */
  intervalMs?: number | ((value: CloudBotsValue<K>) => number | undefined),
  /** `pauseWhileHidden`: no timed re-reads while the window is hidden; showing or focusing it re-reads. */
  options?: { pauseWhileHidden?: boolean }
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
  const pauseWhileHidden = options?.pauseWhileHidden === true
  const visible = useSyncExternalStore(
    pauseWhileHidden ? subscribeWindowParkVisibility : subscribeNothing,
    pauseWhileHidden ? getWindowParkVisible : alwaysVisible,
    pauseWhileHidden ? getWindowParkVisible : alwaysVisible
  )
  const [returnedAt, setReturnedAt] = useState(0)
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
              : every,
          answeredAt: Date.now()
        }
      })
    })
    return () => {
      live = false
    }
  }, [op, key, paramsJson, tick])

  const seq = answer?.key === key ? answer.seq : 0
  const nextMs = answer?.key === key ? answer.nextMs : undefined
  const answeredAt = answer?.key === key ? answer.answeredAt : 0
  const timed = nextMs !== undefined
  useEffect(() => {
    if (!pauseWhileHidden || !timed) {
      return
    }
    return subscribeReturn(() => setReturnedAt(Date.now()))
  }, [pauseWhileHidden, timed])
  useEffect(() => {
    // A read in flight re-arms the timer when it answers.
    if (nextMs === undefined || !visible || loading) {
      return
    }
    // Back after a hidden spell or from another app: re-read now instead of waiting out the period.
    const returned = returnedAt - answeredAt >= RETURN_FRESH_MS
    const delayMs = returned ? 0 : Math.max(0, answeredAt + nextMs - Date.now())
    const timer = setTimeout(() => setTick((n) => n + 1), delayMs)
    return () => clearTimeout(timer)
  }, [seq, nextMs, answeredAt, visible, returnedAt, loading])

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
