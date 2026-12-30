type PartitionRetirementSlot = {
  tail: Promise<void>
  done: Promise<void>
  resolveDone: () => void
  count: number
  attemptedCleanup: boolean
  onReleased?: () => void
}

const slots = new Map<string, PartitionRetirementSlot>()
let startupCleanup: Promise<void> | undefined

// Queued folders have no binding yet. No route may claim one while cold cleanup can delete it.
export function startBrowserRoutePartitionCleanup(collect: () => Promise<unknown>): void {
  startupCleanup ??= collect().then(
    () => {},
    (error: unknown) => console.warn('[browser-route-partition] orphan collection failed:', error)
  )
}

export function whenBrowserRoutePartitionsReady(): Promise<void> | undefined {
  return startupCleanup
}

export function hasRetiringBrowserRoutePartitions(): boolean {
  return slots.size > 0
}

export function listRetiringBrowserRoutePartitions(): string[] {
  return [...slots.keys()]
}

export function isBrowserRoutePartitionRetiring(partition: string): boolean {
  return slots.has(partition)
}

/** Waits until every active or queued retirement for `partition` has settled. */
export async function waitForBrowserRoutePartitionRetirement(partition: string): Promise<void> {
  await startupCleanup
  for (;;) {
    const slot = slots.get(partition)
    if (!slot) {
      return
    }
    await slot.done
  }
}

export type RoutePartitionRetirementOutcome = 'live' | 'cleared' | 'failed' | 'aborted'

/**
 * Serializes retirements of `partition` and holds `onReleased` until every overlapping retirement
 * has finished whenever any retirement attempted cleanup.
 */
export function runSerializedRoutePartitionRetirement(
  partition: string,
  run: () => Promise<RoutePartitionRetirementOutcome>,
  onReleased?: () => void
): Promise<RoutePartitionRetirementOutcome> {
  let slot = slots.get(partition)
  if (!slot) {
    let resolveDone = () => {}
    const done = new Promise<void>((resolve) => {
      resolveDone = resolve
    })
    slot = {
      tail: Promise.resolve(),
      done,
      resolveDone,
      count: 0,
      attemptedCleanup: false
    }
    slots.set(partition, slot)
  }
  const activeSlot = slot
  activeSlot.count += 1
  if (onReleased) {
    activeSlot.onReleased = onReleased
  }

  const execution = activeSlot.tail.then(async (): Promise<RoutePartitionRetirementOutcome> => {
    try {
      const outcome = await run()
      if (outcome !== 'live') {
        activeSlot.attemptedCleanup = true
      }
      return outcome
    } finally {
      activeSlot.count -= 1
      if (activeSlot.count === 0) {
        if (slots.get(partition) === activeSlot) {
          slots.delete(partition)
        }
        try {
          if (activeSlot.attemptedCleanup) {
            activeSlot.onReleased?.()
          }
        } finally {
          activeSlot.resolveDone()
        }
      }
    }
  })

  activeSlot.tail = execution.then(
    () => {},
    () => {}
  )
  return execution
}
