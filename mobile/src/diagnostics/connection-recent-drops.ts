import type { ConnectionLogEntry } from './connection/connection-log-types'

const RECENT_WINDOW_MS = 10 * 60_000
const MAX_LISTED_DROPS = 10
// Fewer than this in the window is ordinary mobile use, not a connection that keeps dropping.
const UNSTABLE_DROPS = 3

type ConnectionDrop = { at: number; path: string; cause: string }

// A drop is a working connection that failed; a failed dial is not one. One failure logs several lines, and
// only its first is counted. Relay closes in the background are not logged: a 1006 there may just be the
// system putting the app to sleep. A direct connection beside a working Relay one is only a speed check
// until 'direct-adopted' says it took over.
function listConnectionDrops(entries: readonly ConnectionLogEntry[]): ConnectionDrop[] {
  const drops: ConnectionDrop[] = []
  let livePath: ConnectionLogEntry['path'] | null = null
  for (const entry of entries) {
    if (entry.verificationProbe) {
      continue
    }
    const { code, path, relayCloseCode, ts, firstTs } = entry
    if (
      code === 'relay-connected' ||
      code === 'direct-adopted' ||
      (code === 'direct-connected' && livePath !== 'relay')
    ) {
      livePath = path
    } else if (code === 'client-session-started') {
      livePath = null
    } else if (
      path !== undefined &&
      path === livePath &&
      (code === 'relay-session-failed' || code === 'liveness-timeout' || code === 'socket-closed')
    ) {
      drops.push({
        at: firstTs ?? ts,
        path,
        cause: [code, relayCloseCode].filter(Boolean).join(' ')
      })
      livePath = null
    }
  }
  return drops
}

/** The report's "Recent drops" lines: a connected phone reads as healthy however often it drops. */
export function describeRecentDrops(
  entries: readonly ConnectionLogEntry[],
  now: number
): { lines: string[]; unstableCount: number | null } {
  const drops = listConnectionDrops(entries)
  // A drop later than now was logged before the clock was set back.
  const recent = drops.filter(({ at }) => at <= now && now - at <= RECENT_WINDOW_MS).length
  return {
    lines: [
      `Recent drops: ${recent} in the last 10 minutes, ${drops.length} in this log (Relay: only while the app was open)`,
      ...drops
        .slice(-MAX_LISTED_DROPS)
        .map((drop) => `- ${new Date(drop.at).toISOString()} ${drop.path} ${drop.cause}`)
    ],
    unstableCount: recent >= UNSTABLE_DROPS ? recent : null
  }
}
