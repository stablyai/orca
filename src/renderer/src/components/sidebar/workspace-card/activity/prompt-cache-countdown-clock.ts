import { useCallback, useSyncExternalStore } from 'react'
import { isWindowVisible } from '@/lib/window-activity/window-visibility-interval'

type Listener = () => void

let currentNow = Date.now()
let timer: ReturnType<typeof setInterval> | null = null
let stopVisibilityWatcher: (() => void) | null = null
const listeners = new Map<Listener, number>()

function publishTick(): void {
  currentNow = Date.now()
  for (const [listener, expiresAt] of listeners) {
    if (currentNow >= expiresAt) {
      listeners.delete(listener)
    }
    listener()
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

function subscribePromptCacheCountdownClock(listener: Listener, expiresAt: number): () => void {
  currentNow = Date.now()
  if (currentNow >= expiresAt) {
    return () => {}
  }
  listeners.set(listener, expiresAt)
  startClock()
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) {
      stopClock()
    }
  }
}

export function usePromptCacheRemainingMs(expiresAt: number): number {
  const subscribe = useCallback(
    (listener: Listener) => subscribePromptCacheCountdownClock(listener, expiresAt),
    [expiresAt]
  )
  const read = () => Math.max(0, expiresAt - currentNow)
  return useSyncExternalStore(subscribe, read, read)
}
