import { getWindowHiddenDeadline, invokeBestEffort } from './terminal-webgl-window-hidden-deadline'

// Stagger invisible prewarmed restores one per frame after visible panes paint on unminimize.
const STAGGERED_RESTORE_FALLBACK_MS = 16

export type StaggeredRestoreEntry = {
  terminalKey?: object
  view: Window & typeof globalThis
  tracked: boolean
  released: boolean
  canRelease: () => boolean
  restoreFromStaggeredQueue: () => void
}

const staggeredRestoreListeners = new WeakMap<object, Set<() => void>>()
const staggeredRestoreQueue = new Set<StaggeredRestoreEntry>()
let staggeredRestoreScheduled = false
let staggeredRestoreCancel: (() => void) | null = null

export function subscribeStaggeredWebglRestore(terminal: object, listener: () => void): () => void {
  const listeners = staggeredRestoreListeners.get(terminal) ?? new Set<() => void>()
  staggeredRestoreListeners.set(terminal, listeners)
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
    if (!listeners.size) {
      staggeredRestoreListeners.delete(terminal)
    }
  }
}

function clearStaggeredRestoreSchedule(): void {
  staggeredRestoreCancel?.()
  staggeredRestoreCancel = null
  staggeredRestoreScheduled = false
}

export function cancelStaggeredRestore(entry: StaggeredRestoreEntry): void {
  staggeredRestoreQueue.delete(entry)
  if (staggeredRestoreQueue.size === 0) {
    clearStaggeredRestoreSchedule()
  }
}

function scheduleNextStaggeredRestore(afterPaint: boolean): void {
  if (staggeredRestoreScheduled || staggeredRestoreQueue.size === 0) {
    return
  }
  const first = staggeredRestoreQueue.values().next().value
  if (!first) {
    return
  }
  const { view } = first
  staggeredRestoreScheduled = true
  const runOne = (): void => {
    staggeredRestoreScheduled = false
    staggeredRestoreCancel = null
    if (getWindowHiddenDeadline() !== null) {
      staggeredRestoreQueue.clear()
      return
    }
    while (staggeredRestoreQueue.size > 0) {
      const next = staggeredRestoreQueue.values().next().value
      if (!next) {
        break
      }
      staggeredRestoreQueue.delete(next)
      if (!next.tracked || !next.released || next.canRelease()) {
        continue
      }
      next.restoreFromStaggeredQueue()
      if (next.terminalKey) {
        staggeredRestoreListeners.get(next.terminalKey)?.forEach(invokeBestEffort)
      }
      break
    }
    if (staggeredRestoreQueue.size > 0) {
      scheduleNextStaggeredRestore(false)
    }
  }
  if (afterPaint && typeof view.requestAnimationFrame === 'function') {
    let timerId: number | null = null
    let rafId: number | null = view.requestAnimationFrame(() => {
      rafId = null
      timerId = view.setTimeout(runOne, 0)
    })
    staggeredRestoreCancel = () => {
      if (rafId !== null) {
        view.cancelAnimationFrame?.(rafId)
        rafId = null
      }
      if (timerId !== null) {
        view.clearTimeout(timerId)
        timerId = null
      }
    }
    return
  }
  if (!afterPaint && typeof view.requestAnimationFrame === 'function') {
    const rafId = view.requestAnimationFrame(runOne)
    staggeredRestoreCancel = () => {
      view.cancelAnimationFrame?.(rafId)
    }
    return
  }
  const timerId = view.setTimeout(runOne, afterPaint ? 0 : STAGGERED_RESTORE_FALLBACK_MS)
  staggeredRestoreCancel = () => {
    view.clearTimeout(timerId)
  }
}

export function enqueueStaggeredRestore(entry: StaggeredRestoreEntry): void {
  staggeredRestoreQueue.add(entry)
  if (!staggeredRestoreScheduled) {
    scheduleNextStaggeredRestore(true)
  }
}
