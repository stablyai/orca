/** Only for the reader's worker in the Bun program. */
import process from 'node:process'

const MAX_GROWTH_BYTES = 8 * 1024 * 1024
const IDLE_MS = 100

type BunHost = { gc: (sync?: boolean) => void }

function isBunHost(value: unknown): value is BunHost {
  return (
    typeof value === 'object' && value !== null && 'gc' in value && typeof value.gc === 'function'
  )
}

/**
 * Closing a database collects all garbage, which costs more than a small read. Here a close does so
 * only once memory grew, and otherwise soon after the last answer.
 */
export function collectGuestReaderByGrowth(): void {
  const bun: unknown = Reflect.get(globalThis, 'Bun')
  if (!isBunHost(bun)) {
    return
  }
  const collectNow = bun.gc
  let collectedAt = process.memoryUsage.rss()
  let idle: ReturnType<typeof setTimeout> | undefined
  const collect = (): void => {
    clearTimeout(idle)
    idle = undefined
    collectNow(true)
    collectedAt = process.memoryUsage.rss()
  }
  bun.gc = () => {
    if (process.memoryUsage.rss() - collectedAt > MAX_GROWTH_BYTES) {
      collect()
      return
    }
    clearTimeout(idle)
    idle = setTimeout(collect, IDLE_MS)
  }
}
