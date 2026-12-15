import type { DaemonSpawner } from '../../launch/daemon-spawner'

const abandonedSpawners = new Set<DaemonSpawner>()
let admissionFenceCount = 0
let admissionFenceWaiters: (() => void)[] = []

/** Retains a daemon spawner from a timed-out/disconnected late startup so full shutdown can still kill it. */
export function rememberAbandonedDaemonSpawner(spawner: DaemonSpawner): void {
  abandonedSpawners.add(spawner)
}

export function clearAbandonedDaemonSpawners(): void {
  abandonedSpawners.clear()
}

export async function shutdownAbandonedDaemonSpawners(): Promise<void> {
  if (abandonedSpawners.size === 0) {
    return
  }
  const toShutdown = [...abandonedSpawners]
  abandonedSpawners.clear()
  await Promise.allSettled(toShutdown.map((spawner) => spawner.shutdown()))
}

export function isDeferredAdmissionFenced(): boolean {
  return admissionFenceCount > 0
}

export function waitForDeferredAdmissionFence(): Promise<void> {
  if (admissionFenceCount === 0) {
    return Promise.resolve()
  }
  return new Promise((resolve) => {
    admissionFenceWaiters.push(resolve)
  })
}

export function acquireDeferredAdmissionFence(): () => void {
  admissionFenceCount += 1
  let released = false
  return () => {
    if (released) {
      return
    }
    released = true
    admissionFenceCount = Math.max(0, admissionFenceCount - 1)
    if (admissionFenceCount === 0) {
      for (const wake of admissionFenceWaiters.splice(0)) {
        wake()
      }
    }
  }
}
