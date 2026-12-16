type PartitionRetirementSlot = {
  tail: Promise<void>
  done: Promise<void>
  resolveDone: () => void
  count: number
  attemptedCleanup: boolean
  onReleased?: () => void
}

const blocked = new Set<string>()
let cleanupUnknown = false

export function setRouteCleanupUnknown(value: boolean): void {
  cleanupUnknown = value
}

export function blockRoutePartitionUntilWiped(partition: string): void {
  blocked.add(partition)
}

export function releaseWipedRoutePartition(partition: string): void {
  blocked.delete(partition)
}

const slots = new Map<string, PartitionRetirementSlot>()

export function hasRetiringBrowserRoutePartitions(): boolean {
  return cleanupUnknown || slots.size > 0 || blocked.size > 0
}

export function listRetiringBrowserRoutePartitions(): string[] {
  return [...new Set([...slots.keys(), ...blocked])]
}

export function isBrowserRoutePartitionRetiring(partition: string): boolean {
  return cleanupUnknown || slots.has(partition) || blocked.has(partition)
}

/** Waits until every active or queued retirement for `partition` has settled. */
export async function waitForBrowserRoutePartitionRetirement(partition: string): Promise<void> {
  for (;;) {
    const slot = slots.get(partition)
    if (!slot) {
      if (cleanupUnknown || blocked.has(partition)) {
        throw new Error('browser_route_partition_cleanup_pending')
      }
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
