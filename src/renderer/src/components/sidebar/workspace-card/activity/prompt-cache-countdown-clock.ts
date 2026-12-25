import { useMemo, useSyncExternalStore } from 'react'
import { isWindowVisible } from '@/lib/window-activity/window-visibility-interval'

type Listener = () => void

let timer: ReturnType<typeof setInterval> | null = null
let stopVisibilityWatcher: (() => void) | null = null
const listeners = new Set<(now: number) => void>()

function publishTick(): void {
  const now = Date.now()
  for (const listener of listeners) {
    listener(now)
  }
  if (listeners.size === 0) {
    stopClock()
  }
}

function stopTimer(): void {
  if (timer === null) {
    return
  }
  clearInterval(timer)
  timer = null
}

function startTimer(): void {
  if (listeners.size === 0 || timer !== null || !isWindowVisible()) {
    return
  }
  timer = setInterval(publishTick, 1000)
}

function reconcileVisibility(): void {
  if (isWindowVisible()) {
    publishTick()
    startTimer()
  } else {
    stopTimer()
  }
}

function startClock(): void {
  if (stopVisibilityWatcher !== null) {
    return
  }
  startTimer()
  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    document.addEventListener('visibilitychange', reconcileVisibility)
    stopVisibilityWatcher = () => {
      document.removeEventListener('visibilitychange', reconcileVisibility)
    }
  } else {
    stopVisibilityWatcher = () => {}
  }
}

function stopClock(): void {
  stopTimer()
  stopVisibilityWatcher?.()
  stopVisibilityWatcher = null
}

function createCountdown(expiresAt: number) {
  let remainingMs = Math.max(0, expiresAt - Date.now())
  const read = () => remainingMs

  function subscribe(listener: Listener): () => void {
    function tick(now: number): void {
      remainingMs = Math.max(0, expiresAt - now)
      if (remainingMs === 0) {
        listeners.delete(tick)
      }
      listener()
    }

    if (remainingMs > 0) {
      remainingMs = Math.max(0, expiresAt - Date.now())
    }
    if (remainingMs > 0) {
      listeners.add(tick)
      startClock()
    }
    return () => {
      listeners.delete(tick)
      if (listeners.size === 0) {
        stopClock()
      }
    }
  }

  return { read, subscribe }
}

export function usePromptCacheRemainingMs(expiresAt: number): number {
  const { read, subscribe } = useMemo(() => createCountdown(expiresAt), [expiresAt])
  return useSyncExternalStore(subscribe, read, read)
}
