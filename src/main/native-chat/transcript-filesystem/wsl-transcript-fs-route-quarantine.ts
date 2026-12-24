import type { ScheduledTask } from './wsl-transcript-fs-scheduled-task'

// After killing a stalled helper, recovery needs a new real task as probe; briefly block then escalate repeat stalls.

const ROUTE_RETRY_DELAY_MULTIPLIER = 2
// A short first strike lets a cold-booting distro recover on the next poll.
export const WSL_TRANSCRIPT_FS_ROUTE_QUARANTINE_BASE_MS = 5_000
// Let infrequent slow wakes restart at base delay rather than inherit yesterday’s strikes.
export const WSL_TRANSCRIPT_FS_ROUTE_STRIKE_DECAY_MS = 5 * 60_000
const MAX_BLOCKED_ROUTES = 512
// A distro that answers every read, but this slowly, would hold a refresh up for as many reads as it has files.
const SLOW_SCAN_READ_MS = 2_000
const SLOW_SCAN_TOTAL_MS = 30_000

type RouteQuarantine = { until: number; strikes: number; setAt: number }
// Use monotonic time so sleep/NTP wall-clock changes cannot distort quarantine.
const blockedRoutes = new Map<string, RouteQuarantine>()

function routeIsBlocked(route: string): boolean {
  const blocked = blockedRoutes.get(route)
  // Retain expired strike history for the next backoff.
  return blocked !== undefined && performance.now() < blocked.until
}

// Time spent on slow scan reads in a row, per lane.
const slowScanMs = new Map<string, number>()

/** `too-slow` once slow reads in a row add up; one quick answer starts the count again. */
function noteScanAnswer(laneKey: string, tookMs: number): 'ok' | 'too-slow' {
  const total = tookMs < SLOW_SCAN_READ_MS ? 0 : (slowScanMs.get(laneKey) ?? 0) + tookMs
  if (total === 0 || total >= SLOW_SCAN_TOTAL_MS) {
    slowScanMs.delete(laneKey)
    return total === 0 ? 'ok' : 'too-slow'
  }
  slowScanMs.set(laneKey, total)
  return 'ok'
}

/** Cap exponential backoff by deadline; sibling lanes admitted before quarantine report one incident. */
function quarantineRoute(route: string, deadlineMs: number, taskStartedAt: number): void {
  const now = performance.now()
  const previous = blockedRoutes.get(route)
  const seed =
    previous !== undefined && now - previous.until <= WSL_TRANSCRIPT_FS_ROUTE_STRIKE_DECAY_MS
      ? previous
      : undefined
  const sameIncident = seed !== undefined && taskStartedAt <= seed.setAt
  const strikes = seed === undefined ? 1 : sameIncident ? seed.strikes : seed.strikes + 1
  const quarantineMs = Math.min(
    WSL_TRANSCRIPT_FS_ROUTE_QUARANTINE_BASE_MS * 2 ** (strikes - 1),
    deadlineMs * ROUTE_RETRY_DELAY_MULTIPLIER
  )
  blockedRoutes.set(route, {
    until: Math.max(seed?.until ?? 0, now + quarantineMs),
    strikes,
    setAt: sameIncident ? seed.setAt : now
  })
  for (const [key, entry] of blockedRoutes) {
    if (now - entry.until > WSL_TRANSCRIPT_FS_ROUTE_STRIKE_DECAY_MS) {
      blockedRoutes.delete(key)
    }
  }
  while (blockedRoutes.size > MAX_BLOCKED_ROUTES) {
    const oldest = blockedRoutes.keys().next()
    if (oldest.done) {
      break
    }
    blockedRoutes.delete(oldest.value)
  }
}

/** Only real mount answers reset strike history. */
function liftRouteQuarantine(route: string): void {
  blockedRoutes.delete(route)
}

type LaneRef = Pick<ScheduledTask<unknown>, 'route' | 'laneKey' | 'priority' | 'startedAt'>

/** A stalled scan blocks its distro's scans only: a slow history folder must not cost a chat its reads. */
export function laneIsBlocked(task: LaneRef): boolean {
  return routeIsBlocked(task.route) || (task.priority === 'scan' && routeIsBlocked(task.laneKey))
}

export function blockStalledLane(task: LaneRef, deadlineMs: number): void {
  quarantineRoute(
    task.priority === 'scan' ? task.laneKey : task.route,
    deadlineMs,
    task.startedAt ?? performance.now()
  )
}

/** The mount answered `task`; `too-slow` when its scans have been slow for too long in a row. */
export function noteMountAnswer(task: LaneRef): 'ok' | 'too-slow' {
  liftRouteQuarantine(task.route)
  if (task.priority !== 'scan') {
    return 'ok'
  }
  liftRouteQuarantine(task.laneKey)
  return noteScanAnswer(task.laneKey, performance.now() - (task.startedAt ?? performance.now()))
}
