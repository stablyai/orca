import type { ConnectionLogEntry } from './connection/connection-log-types'

const RECENT_WINDOW_MS = 10 * 60_000
const MAX_LISTED_DROPS = 10
// Fewer than this in the window is ordinary mobile use, not a connection that keeps dropping.
const UNSTABLE_DROPS = 3

type ConnectionDrop = { at: number; path: string; cause: string; livedMs: number; backMs?: number }

// A drop is a working connection that failed. Failed dials, and the sessions the app itself ends in the
// background, are not drops; one failure logs several lines, and only its first is counted. A direct
// connection beside a working Relay one is usually only a speed check, so it does not take its place.
function listConnectionDrops(entries: readonly ConnectionLogEntry[]): ConnectionDrop[] {
  const drops: ConnectionDrop[] = []
  let live: { path: ConnectionLogEntry['path']; since: number } | null = null
  for (const entry of entries) {
    if (
      entry.code === 'relay-connected' ||
      (entry.code === 'direct-connected' && live?.path !== 'relay')
    ) {
      const last = drops.at(-1)
      if (!live && last) {
        last.backMs ??= entry.ts - last.at
      }
      live = { path: entry.path, since: entry.ts }
    } else if (entry.code === 'client-session-started') {
      live = null
    } else if (
      live !== null &&
      live.path === entry.path &&
      (entry.code === 'relay-session-failed' ||
        entry.code === 'liveness-timeout' ||
        entry.code === 'socket-closed')
    ) {
      const close = entry.relayCloseCode ? ` ${entry.relayCloseCode}` : ''
      drops.push({
        at: entry.firstTs ?? entry.ts,
        path: entry.path ?? 'unknown',
        cause: `${entry.code}${close}`,
        livedMs: (entry.firstTs ?? entry.ts) - live.since
      })
      live = null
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
  const recent = drops.filter((drop) => now - drop.at <= RECENT_WINDOW_MS).length
  const seconds = (ms: number): string => `${Math.max(0, Math.round(ms / 1000))}s`
  return {
    lines: [
      `Recent drops: ${recent} in the last 10 minutes, ${drops.length} in this log`,
      ...drops
        .slice(-MAX_LISTED_DROPS)
        .map(
          (drop) =>
            `- ${new Date(drop.at).toISOString()} ${drop.path} ${drop.cause}, lasted ${seconds(drop.livedMs)}, ${drop.backMs === undefined ? 'not back yet' : `back after ${seconds(drop.backMs)}`}`
        )
    ],
    unstableCount: recent >= UNSTABLE_DROPS ? recent : null
  }
}
