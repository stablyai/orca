export type SystemPowerLifecycleListener = {
  onSuspend: () => void
  onResume: () => void
}

export type SystemPowerState = 'awake' | 'suspended'

const listeners = new Set<SystemPowerLifecycleListener>()
let state: SystemPowerState = 'awake'
/** Suspends published since the process started, and every power event: a reading taken before
 *  either changes may no longer describe the machine. */
let suspends = 0
let generation = 0
let suspendedAt: number | undefined
let sleptMs = 0

export function systemSleepMs(now: number): number {
  return sleptMs + (suspendedAt === undefined ? 0 : Math.max(0, now - suspendedAt))
}

export function hasOpenSystemSleepSample(): boolean {
  return suspendedAt !== undefined
}

/** Close the duration sample without changing the reported power state. */
export function finishSystemSleepSample(at: number): void {
  sleptMs = systemSleepMs(at)
  suspendedAt = undefined
}

export function systemSuspendCount(): number {
  return suspends
}

export function systemPowerGeneration(): number {
  return generation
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

export function publishSystemSuspend(): void {
  suspendedAt ??= Date.now()
  state = 'suspended'
  suspends += 1
  generation += 1
  for (const listener of Array.from(listeners)) {
    if (listeners.has(listener)) {
      notifyListener(listener, state)
    }
  }
}

export function publishSystemResume(): void {
  finishSystemSleepSample(Date.now())
  state = 'awake'
  generation += 1
  for (const listener of Array.from(listeners)) {
    if (listeners.has(listener)) {
      notifyListener(listener, state)
    }
  }
}
