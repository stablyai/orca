// Seated controls that went silent or ran out of time: the relay's pings, and the closes that end
// a dead, expired or leased-out control.
import { RELAY_CLOSE_CODE } from '../../../../packages/relay-contract/src/close-codes'
import { edgeConfig, type Env } from '../env'
import { metric } from '../metrics'
import type { Control, ControlAttachment } from './control-attachment'
import {
  authCloseAt,
  authHold,
  holdThroughKeysOutage,
  mayHoldThroughKeysOutage
} from './control-authorization'
import type { ControlDepartures } from './control-departures'
import { KEEPALIVE_PROBE_MS, socketOpen, type ControlSockets } from './control-sockets'
import type { ObjectAlarm } from './object-alarm'

type LivenessNeeds = {
  sockets: Pick<
    ControlSockets,
    'controls' | 'attachment' | 'attach' | 'send' | 'close' | 'keepalive' | 'lastSeen'
  >
  departures: Pick<ControlDepartures, 'record'>
  alarm: Pick<ObjectAlarm, 'reschedule'>
}
type SilentControl = Control & { seen: number }
// A control this just closed, for ControlDepartures.record. No `goneAt`: gone now.
export type ClosedControl = { code: number; goneAt?: number }

export class ControlLiveness {
  constructor(
    private readonly env: Env,
    private readonly needs: LivenessNeeds
  ) {}

  // Where the host is going away anyway (export, erase, drain, a new control of the same host): a
  // silent control is closed now.
  async closeSilent(now = Date.now()): Promise<void> {
    for (const silent of this.silentControls(now)) {
      this.closeForSilence(silent, now, 'on_demand')
      await this.needs.departures.record(
        silent.ws,
        RELAY_CLOSE_CODE.PEER_DROPPED,
        '',
        this.goneAt(silent.seen, now)
      )
    }
  }

  // Where a phone needs the host: a silent keepalive control may be alive with its own timer held
  // back (a sleeping app), so it is sent one relay ping, answered from socket I/O, and closed only if
  // nothing arrives within KEEPALIVE_PROBE_MS (alarm). Meanwhile it counts as live, as a control
  // inside the silence timeout always did.
  async probeSilent(now = Date.now()): Promise<void> {
    let probed = false
    for (const { ws, a, seen } of this.silentControls(now)) {
      if (!this.needs.sockets.keepalive(a) || (a.probeAt !== undefined && a.probeAt >= seen)) {
        continue
      }
      this.probe(ws, a, now)
      probed = true
    }
    if (probed) {
      await this.needs.alarm.reschedule()
    }
  }

  // The alarm's look at one seated control: pings it when due, or closes it and says how it ended.
  // Synchronous, so nothing else runs between what it read and what it wrote.
  check(ws: WebSocket, a: ControlAttachment, now: number): ClosedControl | null {
    const { sockets } = this.needs
    const { silenceTimeoutMs, pingIntervalMs } = edgeConfig(this.env)
    const keepalive = sockets.keepalive(a)
    const seen = a.lastPongAt === undefined ? now : sockets.lastSeen(ws, a)
    const silent = now - seen > silenceTimeoutMs
    // A keepalive control gets one relay ping first (probeSilent); closed if it stays silent.
    if (keepalive && silent && (a.probeAt === undefined || a.probeAt < seen)) {
      this.probe(ws, a, now)
      return null
    }
    if (silent && (!keepalive || now - a.probeAt! >= KEEPALIVE_PROBE_MS - 50)) {
      this.closeForSilence({ ws, a, seen }, now, 'alarm')
      return { code: RELAY_CLOSE_CODE.PEER_DROPPED }
    }
    // Same order as the cells' heartbeat: expired auth past its grace, then the 6 h lease.
    if (now > authCloseAt(a)) {
      // A host already silent past the limit is gone (asleep, offline): it closes as one, so
      // drop counts stay comparable with the cells, whose pings would have closed it earlier.
      // Its probe is cut short: the expired authorization ends the socket either way.
      if (silent) {
        this.closeForSilence({ ws, a, seen }, now, 'expired')
        return { code: RELAY_CLOSE_CODE.PEER_DROPPED, goneAt: this.goneAt(seen, now) }
      }
      // An unjudged latest refresh is an outage, not a bad credential: an open socket is held once
      // per token and runs on as before (lease, pings, silence). A verified refresh ends the hold;
      // an invalid one closes the socket.
      if (!mayHoldThroughKeysOutage(a) || !socketOpen(ws)) {
        this.closeExpired(ws, a, now, seen)
        return { code: RELAY_CLOSE_CODE.BAD_OUTER_CREDENTIAL }
      }
      holdThroughKeysOutage(a)
      sockets.attach(ws, a)
      metric(
        this.env,
        'auth_expired_held',
        Math.round((now - a.keysUnavailableAt!) / 1000),
        'held',
        [Math.round((now - a.claims.exp) / 1000)],
        keepalive ? 'keepalive' : 'legacy',
        a.place
      )
    }
    if (a.leaseExpiresAt !== undefined && now > a.leaseExpiresAt) {
      sockets.send(ws, { type: 'drain', graceMs: 0, recovery: 'resolve-director' })
      sockets.close(ws, RELAY_CLOSE_CODE.DRAINING, 'control lease expired')
      return { code: RELAY_CLOSE_CODE.DRAINING }
    }
    if (!keepalive && now - (a.lastPingAt ?? 0) >= pingIntervalMs - 50) {
      if (a.lastPingAt) {
        metric(
          this.env,
          'alarm_lag_ms',
          Math.max(0, now - (a.lastPingAt + pingIntervalMs)),
          '',
          [],
          '',
          a.place
        )
      }
      sockets.send(ws, { type: 'ping', t: now })
      a.lastPingAt = now
      sockets.attach(ws, a)
    }
    return null
  }

  // Active controls silent past the timeout. No liveness field (attachments older than it): the
  // alarm judges those, as before.
  private silentControls(now: number): SilentControl[] {
    const { sockets } = this.needs
    return sockets.controls().flatMap((ws) => {
      const a = sockets.attachment(ws)
      if (a?.k !== 'control' || a.phase !== 'active' || a.lastPongAt === undefined) {
        return []
      }
      const seen = sockets.lastSeen(ws, a)
      return now - seen > edgeConfig(this.env).silenceTimeoutMs ? [{ ws, a, seen }] : []
    })
  }

  // The latest the ping alarm would have found it, so rebind and the orphan grace are never
  // shorter than before.
  private goneAt(seen: number, now: number): number {
    const { silenceTimeoutMs, pingIntervalMs } = edgeConfig(this.env)
    return Math.min(now, seen + silenceTimeoutMs + pingIntervalMs)
  }

  private probe(ws: WebSocket, a: ControlAttachment, now: number): void {
    this.needs.sockets.send(ws, { type: 'ping', t: now })
    a.probeAt = now
    this.needs.sockets.attach(ws, a)
  }

  // Metric: value = seconds silent, label = where it was found, reason = keepalive | legacy;
  // double2 = seconds since it became active (-1 if unknown).
  private closeForSilence(
    { ws, a, seen }: SilentControl,
    now: number,
    found: 'alarm' | 'on_demand' | 'expired'
  ): void {
    metric(
      this.env,
      'silence_close',
      Math.round((now - seen) / 1000),
      found,
      [activeAgeS(a, now)],
      this.needs.sockets.keepalive(a) ? 'keepalive' : 'legacy',
      a.place
    )
    this.needs.sockets.close(ws, RELAY_CLOSE_CODE.PEER_DROPPED, 'control silence timeout')
  }

  private closeExpired(ws: WebSocket, a: ControlAttachment, now: number, seen: number): void {
    const sinceRefreshS =
      a.lastRefreshAt === undefined ? -1 : Math.round((now - a.lastRefreshAt) / 1000)
    const seenAgoS = Math.round((now - seen) / 1000)
    const label = authHold(a)
      ? 'keys_unavailable'
      : a.lastRefreshAt === undefined
        ? 'never'
        : 'refreshed'
    metric(
      this.env,
      'auth_expired_close',
      sinceRefreshS,
      label,
      [seenAgoS, activeAgeS(a, now)],
      this.needs.sockets.keepalive(a) ? 'keepalive' : 'legacy',
      a.place
    )
    this.needs.sockets.close(
      ws,
      RELAY_CLOSE_CODE.BAD_OUTER_CREDENTIAL,
      'relay authorization expired'
    )
  }
}

function activeAgeS(a: ControlAttachment, now: number): number {
  return a.activeAt === undefined ? -1 : Math.round((now - a.activeAt) / 1000)
}
