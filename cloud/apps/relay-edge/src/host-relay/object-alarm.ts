// The object's single alarm: set to the earliest thing any part of the host is waiting for.
import { directorConfig } from '../director-config'
import { edgeConfig, type Env } from '../env'
import { NO_DEADLINE } from './control-attachment'
import { authCloseAt, authHold } from './control-authorization'
import { KEEPALIVE_PROBE_MS, type ControlSockets } from './control-sockets'
import type { Conns, HostConnections } from './host-connections'
import type { HostSession } from './host-session'
import type { SweepSchedule } from './sweep-schedule'
import type { UserIndexQueue } from './user-index-queue'

type AlarmSources = {
  sockets: Pick<ControlSockets, 'all' | 'attachment' | 'active' | 'keepalive' | 'lastSeen'>
  connections: Pick<HostConnections, 'read'>
  session: Pick<HostSession, 'read'>
  sweepSchedule: Pick<SweepSchedule, 'read' | 'save'>
  userIndex: Pick<UserIndexQueue, 'pending'>
}

export class ObjectAlarm {
  constructor(
    private readonly storage: DurableObjectStorage,
    private readonly env: Env,
    private readonly sources: AlarmSources
  ) {}

  async reschedule(): Promise<void> {
    const { sockets, connections, session, sweepSchedule, userIndex } = this.sources
    const config = edgeConfig(this.env)
    let next = NO_DEADLINE
    let conns: Conns | null = null
    for (const ws of sockets.all()) {
      const a = sockets.attachment(ws)
      if (!a) {
        continue
      }
      if (a.k !== 'control' || a.phase !== 'active') {
        next = Math.min(next, a.deadline)
        continue
      }
      next = Math.min(next, authCloseAt(a) + 1, (a.leaseExpiresAt ?? NO_DEADLINE - 1) + 1)
      if (!sockets.keepalive(a)) {
        next = Math.min(next, (a.lastPingAt ?? 0) + config.pingIntervalMs)
        continue
      }
      const seen = sockets.lastSeen(ws, a)
      if (a.probeAt !== undefined && a.probeAt >= seen) {
        next = Math.min(next, a.probeAt + KEEPALIVE_PROBE_MS)
        continue
      }
      // Phones attached or waiting: their splices must close on time if the host dies, so check
      // its silence when it would run out. Likewise under a keys-outage hold, so a dead host is not
      // kept until the hold ends. Otherwise no alarm for liveness at all.
      if (authHold(a) || Object.keys((conns ??= await connections.read())).length > 0) {
        next = Math.min(next, seen + config.silenceTimeoutMs + 1)
      }
    }
    const stored = await session.read()
    // A live seat is never orphaned: a stale mark must not re-arm the alarm every millisecond.
    if (stored?.orphanedAt != null && !sockets.active()) {
      next = Math.min(next, stored.orphanedAt + config.orphanGraceMs)
    }
    if (config.backend === 'object') {
      // The sweep keeps an alarm armed on every object with storage, so idle ones still get cleaned.
      let sweepAt = await sweepSchedule.read()
      if (sweepAt === undefined) {
        sweepAt = Date.now() + config.sweepIntervalMs
        await sweepSchedule.save(sweepAt)
      }
      next = Math.min(next, sweepAt)
    }
    // An erasure index write still unacknowledged (user-index.ts). Director off: not even read.
    if (directorConfig(this.env)) {
      const indexRetryAt = (await userIndex.pending())?.retryAt
      if (indexRetryAt !== undefined) {
        next = Math.min(next, indexRetryAt)
      }
    }
    if (next === NO_DEADLINE) {
      await this.storage.deleteAlarm()
      return
    }
    const current = await this.storage.getAlarm()
    if (current === null || current > next || current < Date.now()) {
      await this.storage.setAlarm(Math.max(next, Date.now() + 1))
    }
  }
}
