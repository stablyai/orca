// One C1 read kept fresh while a page shows it. A failed refresh keeps the last answer on screen.
import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  CloudBotsFailure,
  CloudBotsOp,
  CloudBotsParams,
  CloudBotsValue
} from '../../../../shared/cloud-bots-ipc/cloud-bots-ipc-contract'
import { cloudBotsCall } from './cloud-bots-call'

export type CloudBotsQuery<T> =
  | { state: 'loading'; reload: () => void }
  | { state: 'ready'; value: T; refreshing: boolean; reload: () => void }
  | { state: 'error'; failure: CloudBotsFailure; reload: () => void }

export function useCloudBotsQuery<K extends CloudBotsOp>(
  op: K,
  params: CloudBotsParams<K> | null,
  /** Re-read on this period while mounted; omitted, only on `reload`. */
  intervalMs?: number | ((value: CloudBotsValue<K>) => number | undefined)
): CloudBotsQuery<CloudBotsValue<K>> {
  type T = CloudBotsValue<K>
  const [value, setValue] = useState<T | null>(null)
  const [failure, setFailure] = useState<CloudBotsFailure | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const [tick, setTick] = useState(0)
  const key = params === null ? null : JSON.stringify(params)
  const paramsRef = useRef(params)
  paramsRef.current = params
  const intervalRef = useRef(intervalMs)
  intervalRef.current = intervalMs
  useEffect(() => {
    setValue(null)
    setFailure(null)
  }, [op, key])
  useEffect(() => {
    const current = paramsRef.current
    if (current === null) {
      return
    }
    let live = true
    let timer: ReturnType<typeof setTimeout> | null = null
    setRefreshing(true)
    void cloudBotsCall(op, current).then((result) => {
      if (!live) {
        return
      }
      setRefreshing(false)
      if (result.ok) {
        setValue(result.value)
        setFailure(null)
      } else {
        setFailure(result.error)
      }
      const every = intervalRef.current
      const next = typeof every === 'function' ? (result.ok ? every(result.value) : 15_000) : every
      if (next !== undefined) {
        timer = setTimeout(() => setTick((n) => n + 1), next)
      }
    })
    return () => {
      live = false
      if (timer) {
        clearTimeout(timer)
      }
    }
  }, [op, key, tick])
  const reload = useCallback(() => setTick((n) => n + 1), [])
  if (value !== null) {
    return { state: 'ready', value, refreshing, reload }
  }
  if (failure !== null) {
    return { state: 'error', failure, reload }
  }
  return { state: 'loading', reload }
}
