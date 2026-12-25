import { useEffect, useState } from 'react'
import { formatDateKey } from './calendar-todo-model'

function subscribeLocalMidnightRefresh(onSync: () => void): () => void {
  let timerId: ReturnType<typeof setTimeout> | null = null

  const scheduleNextMidnight = (): void => {
    if (timerId !== null) {
      clearTimeout(timerId)
    }
    const now = new Date()
    const nextMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 0, 50)
    const delayMs = Math.max(1_000, nextMidnight.getTime() - now.getTime())
    timerId = setTimeout(() => {
      onSync()
      scheduleNextMidnight()
    }, delayMs)
  }

  scheduleNextMidnight()
  const onVisibilityOrFocus = (): void => {
    if (typeof document === 'undefined' || document.visibilityState === 'visible') {
      onSync()
      scheduleNextMidnight()
    }
  }
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisibilityOrFocus)
  }
  if (typeof window !== 'undefined') {
    window.addEventListener('focus', onVisibilityOrFocus)
  }
  return () => {
    if (timerId !== null) {
      clearTimeout(timerId)
    }
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', onVisibilityOrFocus)
    }
    if (typeof window !== 'undefined') {
      window.removeEventListener('focus', onVisibilityOrFocus)
    }
  }
}

export function useLocalTodayKey(): [string, (next: string) => void] {
  const [todayKey, setTodayKey] = useState(() => formatDateKey(new Date()))

  useEffect(
    () =>
      subscribeLocalMidnightRefresh(() => {
        const nextKey = formatDateKey(new Date())
        setTodayKey((prev) => (prev === nextKey ? prev : nextKey))
      }),
    []
  )

  return [todayKey, setTodayKey]
}
