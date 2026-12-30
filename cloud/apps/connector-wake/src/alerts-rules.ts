// Wake alert rules over per-window counts of the wake dataset (metrics.ts events; alerts.ts reads
// them). Messages carry counts and shares only, never a host or account id.
import {
  thresholds as edgeThresholds,
  type AlertsEnv,
  type Counts,
  type Thresholds
} from '../../relay-edge/src/alerts-rules'

export type { Counts }

export type WakeAlertsEnv = AlertsEnv & {
  // RECONNECT_SURGE_MIN (AlertsEnv) is reconnect-surge's floor on both late reconnects and drops.
  // no-socket-share fires above NO_SOCKET_PCT (5) percent of wakes, at >= NO_SOCKET_MIN (50) wakes.
  NO_SOCKET_PCT?: string
  NO_SOCKET_MIN?: string
  // auth-refusals (a share of upgrades) needs at least this many upgrades per window, and never less
  // than MIN_VOLUME; below it auth-refusals-low-volume needs LOW_VOLUME_401_MIN refusals. Default 200.
  AUTH_MIN_UPGRADES?: string
  // Comma-separated rule ids this deployment never evaluates (e.g. 'silent' where no clients run).
  ALERTS_OFF?: string
  // Which rules are firing and when each was last posted (alerts.ts). Unbound: every breaching run posts.
  ALERT_STATE?: KVNamespace
}

export type WakeThresholds = Thresholds & {
  noSocketPct: number
  noSocketMin: number
  probesPerWindow: number
  authMinUpgrades: number
}

export const WINDOW_MIN = 15
// The cron runs every 5 min, and each run's edge probe is one refused upgrade (refuse 401 'token').
// Cron jitter can put one more probe than WINDOW_MIN / PROBE_EVERY_MIN inside a window.
const PROBE_EVERY_MIN = 5
const ADMIN_FAILURES_MIN = 3
const WAKE_ERRORS_MIN = 3
// Refusals either auth rule needs, whatever the share: 2 refusals in a small window (one host
// whose token keeps failing, e.g. a skewed clock after a refresh) is not worth a page.
const LOW_VOLUME_401_MIN = 5
// reconnect-surge. A Durable Object retirement wave (Cloudflare moving objects, mostly in Asia)
// closes sockets 1006 and every desktop is back within 5 s: on 2026-11-24 (15:30 and 21:20 UTC)
// opens went 6x and drops 7x while reconnects stayed 1.6x the drops and those 30 s - 1 h late
// stayed at 9-20 a window. That is not an outage. One is drops the desktops do not come back
// from (fewer reconnects than RECOVERED_SHARE of them), drops with failing wakes, or sockets
// that come back late, or sockets that stay open but stop answering (the desktop terminates after
// two missed keepalives, ~50 s, redials within 1 s, and the new socket replaces the stuck one 4409).
// Reconnects are judged in excess of the previous window, as drops are: steady-state reconnects
// (after sleep, app restarts, graceful closes) run 3-8x the drops and would hide a regional loss.
const RECOVERED_SHARE = 0.5
// Gaps (ms) that count as late: past a fast reconnect, and short of a host that was simply away
// (after a switch widening, returning hosts report gaps of hours).
const LATE_RECONNECT_MS = 30_000
const LATE_RECONNECT_MAX_MS = 3_600_000
// Close codes that are no drop: 1000 normal, 1001 going away (the runtime or desktop leaving
// cleanly), 1005 the desktop's own close without a code (it left wake: a switch narrowing, a quit),
// 4409 replaced by its own newer socket.
const GRACEFUL_CLOSES = ['1000', '1001', '1005', '4409']

function positive(value: string | undefined, fallback: number): number {
  const parsed = Number(value)
  return value !== undefined && value !== '' && Number.isFinite(parsed) && parsed >= 0
    ? parsed
    : fallback
}

export function thresholds(env: WakeAlertsEnv): WakeThresholds {
  return {
    ...edgeThresholds(env),
    noSocketPct: positive(env.NO_SOCKET_PCT, 5),
    noSocketMin: positive(env.NO_SOCKET_MIN, 50),
    probesPerWindow: env.EDGE_PROBE_URL ? WINDOW_MIN / PROBE_EVERY_MIN + 1 : 0,
    authMinUpgrades: Math.max(positive(env.AUTH_MIN_UPGRADES, 200), positive(env.MIN_VOLUME, 200))
  }
}

// Each column the SQL sums per minute, weighted by Analytics Engine sampling. blobs: [event, label,
// version, reason, place]; double1 is the event's value (a wake event's value is its host count).
export const COLUMNS = {
  socket_open: "sumIf(_sample_interval, blob1 = 'socket_open')",
  refuse_401: "sumIf(_sample_interval, blob1 = 'refuse' AND blob4 = 'token')",
  refuse_country: "sumIf(_sample_interval, blob1 = 'refuse' AND blob4 = 'country')",
  keys_unavailable: "sumIf(_sample_interval, blob1 = 'upgrade' AND blob2 = 'keys_unavailable')",
  object_unavailable: "sumIf(_sample_interval, blob1 = 'upgrade' AND blob2 = 'object_unavailable')",
  admin_failures: "sumIf(_sample_interval, blob1 = 'admin' AND blob2 != '200')",
  wakes: "sumIf(_sample_interval * double1, blob1 = 'wake')",
  wake_no_socket: "sumIf(_sample_interval * double1, blob1 = 'wake' AND blob2 = 'no_socket')",
  wake_error: "sumIf(_sample_interval * double1, blob1 = 'wake' AND blob2 = 'error')",
  events: "sumIf(_sample_interval, blob1 != 'refuse')",
  // Desktop-reported gap since its previous socket closed, one per reconnect (double1 = ms).
  reconnects: "sumIf(_sample_interval, blob1 = 'reconnect_gap')",
  reconnects_late: `sumIf(_sample_interval, blob1 = 'reconnect_gap' AND double1 > ${LATE_RECONNECT_MS} AND double1 <= ${LATE_RECONNECT_MAX_MS})`,
  drops: `sumIf(_sample_interval, blob1 = 'socket_close' AND blob2 NOT IN (${GRACEFUL_CLOSES.map((code) => `'${code}'`).join(', ')}))`,
  // An accepted socket that displaced an open one for its host (the older closes 4409).
  replaced: "sumIf(_sample_interval, blob1 = 'socket_open' AND blob2 = 'replaced')"
} as const

// Counts per whole minute before atSec (0 = the last minute), so one query gives both windows.
// atSec is the run's scheduled time, never the query's NOW().
export const SQL = (dataset: string, fromMin: number, atSec: number) => `
SELECT
  intDiv(${atSec} - toUInt32(timestamp), 60) AS ago,
${Object.entries(COLUMNS)
  .map(([name, sum]) => `  ${sum} AS ${name}`)
  .join(',\n')}
FROM ${dataset}
WHERE timestamp > toDateTime(${atSec - fromMin * 60}) AND timestamp <= toDateTime(${atSec})
GROUP BY ago
FORMAT JSON`

// holds: once firing, whether it still is. Default: breach again. A rule that starts on a change
// (silent: traffic stopping) needs it, or it would resolve as soon as the change is old news.
export type Rule = {
  id: string
  describe: (now: Counts, t: WakeThresholds) => string
  breach: (c: Counts, t: WakeThresholds, prior?: Counts) => boolean
  holds?: (c: Counts, t: WakeThresholds) => boolean
}

const pct = (a: number, b: number) => (b > 0 ? (100 * a) / b : 0)
// Every upgrade that reached the token check or the country check.
const upgrades = (c: Counts) =>
  c.socket_open + c.refuse_401 + c.refuse_country + c.keys_unavailable + c.object_unavailable
// Refusals other than the alerts' own probes.
const refusals401 = (c: Counts, t: WakeThresholds) => Math.max(0, c.refuse_401 - t.probesPerWindow)
// Never on an empty window, even with RECONNECT_SURGE_MIN set to 0.
const surged = (now: number, before: number, t: WakeThresholds) =>
  now > 0 && now >= Math.max(3 * before, t.surgeMin)
const lateSurge = (c: Counts, t: WakeThresholds, prior: Counts) =>
  surged(c.reconnects_late, prior.reconnects_late, t)
// Fewer extra reconnects than RECOVERED_SHARE of the extra drops: drops nobody came back from.
const unrecovered = (c: Counts, prior: Counts) =>
  Math.max(0, c.reconnects - prior.reconnects) < RECOVERED_SHARE * (c.drops - prior.drops)
const harmfulDrops = (c: Counts, t: WakeThresholds, prior: Counts) =>
  surged(c.drops, prior.drops, t) && (unrecovered(c, prior) || c.wake_error >= WAKE_ERRORS_MIN)
// A retirement wave closes sockets 1006 before the desktops redial, so it replaces none.
const replaceSurge = (c: Counts, t: WakeThresholds, prior: Counts) =>
  surged(c.replaced, prior.replaced, t)

export const RULES: Rule[] = [
  {
    // A desktop refused at upgrade falls back to long-poll; a spike means good tokens are refused.
    id: 'auth-refusals',
    breach: (c, t) =>
      upgrades(c) >= t.authMinUpgrades &&
      refusals401(c, t) >= LOW_VOLUME_401_MIN &&
      pct(refusals401(c, t), upgrades(c)) > 0.5,
    describe: (c, t) =>
      `401 refusals ${refusals401(c, t)} = ${pct(refusals401(c, t), upgrades(c)).toFixed(2)}% of upgrades`
  },
  {
    // Below the share rules' volume a handful of 401s is still worth a look.
    id: 'auth-refusals-low-volume',
    breach: (c, t) => upgrades(c) < t.authMinUpgrades && refusals401(c, t) >= LOW_VOLUME_401_MIN,
    describe: (c, t) =>
      `401 refusals ${refusals401(c, t)} in ${WINDOW_MIN} min at low volume (${upgrades(c)} upgrades)`
  },
  {
    // Sockets dropped en masse (deploy, eviction, runtime restart) and the desktops did not come
    // straight back: late reconnects surged, or drops surged and few extra reconnects followed or
    // wakes failed; or sockets were stuck open and every desktop replaced its own (4409) at once.
    // A drop wave every desktop is back from within seconds (an object retirement wave) is quiet.
    id: 'reconnect-surge',
    breach: (c, t, prior) =>
      prior !== undefined &&
      (lateSurge(c, t, prior) || harmfulDrops(c, t, prior) || replaceSurge(c, t, prior)),
    describe: (c) =>
      `drops ${c.drops}, reconnects ${c.reconnects} (${c.reconnects_late} ${LATE_RECONNECT_MS / 1000} s - ` +
      `${LATE_RECONNECT_MAX_MS / 3_600_000} h late), replaced sockets ${c.replaced}, failed wakes ${c.wake_error} in ${WINDOW_MIN} min`
  },
  {
    // Upgrades whose forward to the host's object failed (a handled 503, so cloudflare-errors never
    // sees it). Same floor and share as cloudflare-errors, which counted these before they were caught.
    id: 'object-unavailable',
    breach: (c, t) =>
      c.object_unavailable > t.cfErrorsMin &&
      pct(c.object_unavailable, upgrades(c)) > t.cfErrorsPct,
    describe: (c) =>
      `upgrades whose object forward failed ${c.object_unavailable} = ${pct(c.object_unavailable, upgrades(c)).toFixed(1)}% of ${upgrades(c)} upgrades in ${WINDOW_MIN} min`
  },
  {
    // The connector's publisher calls refused: its key, issuer or body is wrong.
    id: 'admin-failures',
    breach: (c) => c.admin_failures >= ADMIN_FAILURES_MIN,
    describe: (c) => `${c.admin_failures} failed admin calls in ${WINDOW_MIN} min`
  },
  {
    // A wake that reached an object but failed there (its socket send threw, or the call failed).
    // The object catches it, so Cloudflare's error counts never see it.
    id: 'wake-errors',
    breach: (c) => c.wake_error >= WAKE_ERRORS_MIN,
    describe: (c) => `${c.wake_error} wakes failed in ${WINDOW_MIN} min, of ${c.wakes} wakes`
  },
  {
    // Wakes for hosts the connector believes are on wake that have no socket here. Hosts in refused
    // countries are always no_socket and the dataset cannot tell them apart (their wake reaches an
    // object no socket ever reached), so NO_SOCKET_PCT must sit above their share of the cohort.
    id: 'no-socket-share',
    breach: (c, t) => c.wakes >= t.noSocketMin && pct(c.wake_no_socket, c.wakes) > t.noSocketPct,
    describe: (c) =>
      `wakes with no socket ${c.wake_no_socket} = ${pct(c.wake_no_socket, c.wakes).toFixed(1)}% of ${c.wakes} wakes`
  },
  {
    // Dead man: sockets, wakes and admin calls stopped after a window that had some. Refusals are
    // left out, so the alerts' own probes never keep it quiet.
    id: 'silent',
    breach: (c, t, prior) => prior !== undefined && prior.events >= t.minVolume && c.events === 0,
    // Still silent until events come back, however long ago traffic stopped.
    holds: (c) => c.events === 0,
    describe: () => `no wake events in ${WINDOW_MIN} min`
  },
  {
    // Worker / Durable Object invocations that ended in an error (Cloudflare GraphQL; never breaching
    // when no token reads it).
    id: 'cloudflare-errors',
    breach: (c, t) =>
      (c.cf_errors ?? 0) > t.cfErrorsMin &&
      pct(c.cf_errors ?? 0, c.cf_invocations ?? 0) > t.cfErrorsPct,
    describe: (c) =>
      `Worker/Durable Object errors ${c.cf_errors} = ${pct(c.cf_errors ?? 0, c.cf_invocations ?? 0).toFixed(1)}% of ${c.cf_invocations} invocations in ${WINDOW_MIN} min`
  }
]
