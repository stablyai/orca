export type SystemPowerLifecycleListener = {
  onSuspend: () => void
  onResume: () => void
}

export type SystemPowerState = 'awake' | 'suspended'

const listeners = new Set<SystemPowerLifecycleListener>()
const resumeListeners = new Set<() => void>()
let state: SystemPowerState = 'awake'
/** Suspends published since the process started, and every power event: a reading taken before
 *  either changes may no longer describe the machine. */
let suspends = 0
let generation = 0
let lastSuspendAtMs: number | null = null
let lastResumeAtMs: number | null = null

export function systemSuspendCount(): number {
  return suspends
}

export function systemPowerGeneration(): number {
  return generation
}

export type SystemPowerTimestamps = {
  lastSuspendAtMs: number | null
  lastResumeAtMs: number | null
}

/** Monotonic performance.now() timestamps of the most recent suspend and resume events. */
export function getSystemPowerTimestamps(): SystemPowerTimestamps {
  return { lastSuspendAtMs, lastResumeAtMs }
}

function notifyListener(listener: SystemPowerLifecycleListener, nextState: SystemPowerState): void {
  try {
    if (nextState === 'suspended') {
      listener.onSuspend()
    } else {
      listener.onResume()
    }
  } catch (error) {
    console.error('[power] System lifecycle listener failed:', error)
  }
}

export function getSystemPowerState(): SystemPowerState {
  return state
}

export function subscribeSystemPowerLifecycle(listener: SystemPowerLifecycleListener): () => void {
  listeners.add(listener)
  notifyListener(listener, state)
  return () => listeners.delete(listener)
}

/** Runs on future OS resumes published by registerSystemResumeBroadcast, without firing on subscribe. */
export function onSystemResume(listener: () => void): () => void {
  resumeListeners.add(listener)
  return () => resumeListeners.delete(listener)
}

export function publishSystemSuspend(atMs = performance.now()): void {
  state = 'suspended'
  suspends += 1
  generation += 1
  lastSuspendAtMs = atMs
  for (const listener of Array.from(listeners)) {
    if (listeners.has(listener)) {
      notifyListener(listener, state)
    }
  }
}

export function publishSystemResume(atMs = performance.now()): void {
  state = 'awake'
  generation += 1
  lastResumeAtMs = atMs
  for (const listener of Array.from(listeners)) {
    if (listeners.has(listener)) {
      notifyListener(listener, state)
    }
  }
  for (const listener of Array.from(resumeListeners)) {
    if (resumeListeners.has(listener)) {
      try {
        listener()
      } catch (error) {
        console.error('[power] System resume listener failed:', error)
      }
    }
  }
}
