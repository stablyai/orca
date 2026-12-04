type PartitionRetirementSlot = {
  tail: Promise<void>
  done: Promise<void>
  resolveDone: () => void
  count: number
  lastCleanupSucceeded: boolean | null
}

const slots = new Map<string, PartitionRetirementSlot>()

export function isBrowserRoutePartitionRetiring(partition: string): boolean {
  return slots.has(partition)
}

/** Waits until every active or queued retirement for `partition` has settled. */
export async function waitForBrowserRoutePartitionRetirement(partition: string): Promise<void> {
  for (;;) {
    const slot = slots.get(partition)
    if (!slot) {
      return
    }
    await slot.done
  }
}

export type RoutePartitionRetirementOutcome = 'live' | 'cleared' | 'failed'

/**
 * Serializes retirements of `partition` and holds `onReleased` until every overlapping retirement
 * has finished and the latest cleanup succeeded.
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
      lastCleanupSucceeded: null
    }
    slots.set(partition, slot)
  }
  const activeSlot = slot
  activeSlot.count += 1

  const execution = activeSlot.tail.then(async (): Promise<RoutePartitionRetirementOutcome> => {
    try {
      const outcome = await run()
      if (outcome === 'cleared') {
        activeSlot.lastCleanupSucceeded = true
      } else if (outcome === 'failed') {
        activeSlot.lastCleanupSucceeded = false
      }
      return outcome
    } finally {
      activeSlot.count -= 1
      if (activeSlot.count === 0) {
        if (slots.get(partition) === activeSlot) {
          slots.delete(partition)
        }
        try {
          if (activeSlot.lastCleanupSucceeded === true) {
            onReleased?.()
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
