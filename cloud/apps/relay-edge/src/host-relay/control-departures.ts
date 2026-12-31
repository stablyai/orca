// What a control leaves behind when its socket goes: the metrics, an orphaned session, and phones
// that were waiting for it.
import { RELAY_CLOSE_CODE } from '../../../../packages/relay-contract/src/close-codes'
import type { Env } from '../env'
import { metric } from '../metrics'
import { challengeRejection } from './challenge-rejection'
import type { ControlSockets } from './control-sockets'
import type { HostConnections } from './host-connections'
import { orphaned, type HostSession } from './host-session'
import type { ObjectAlarm } from './object-alarm'

type DepartureNeeds = {
  sockets: Pick<ControlSockets, 'attachment' | 'detach' | 'active'>
  session: Pick<HostSession, 'read' | 'save' | 'recordControlClose'>
  connections: Pick<HostConnections, 'closeSplices'>
  alarm: Pick<ObjectAlarm, 'reschedule'>
}

export class ControlDepartures {
  constructor(
    private readonly env: Env,
    private readonly needs: DepartureNeeds
  ) {}

  // `goneAt`: when the control was last known alive plus the silence timeout, for a control found
  // dead later than the alarm would have found it; the orphan grace counts from then.
  async record(ws: WebSocket, code: number, reason: string, goneAt = Date.now()): Promise<void> {
    const { sockets, session, connections, alarm } = this.needs
    const a = sockets.attachment(ws)
    if (!a) {
      return
    }
    // During webSocketClose the closing socket is still listed; clear it first so it can't count as live.
    sockets.detach(ws)
    if (a.k === 'control' && a.phase === 'active') {
      metric(this.env, 'control_close', 1, String(code), [], '', a.place)
    }
    // Never seated: the phase reached says where the handshake stopped (phones only see 4404).
    else if (a.k === 'control') {
      metric(
        this.env,
        'control_handshake_end',
        1,
        a.phase,
        [a.openedAt === undefined ? -1 : Date.now() - a.openedAt],
        String(code),
        a.place,
        a.phase === 'proof' && code === RELAY_CLOSE_CODE.BAD_OUTER_CREDENTIAL
          ? challengeRejection(reason)
          : ''
      )
    }
    if (a.k === 'control' && a.phase === 'active' && !sockets.active()) {
      await session.recordControlClose({ goneAt, closedAt: Date.now(), code })
      const stored = await session.read()
      if (stored && stored.generation === a.generation) {
        await session.save(orphaned(stored, goneAt, reason))
      }
      // Pending phones have nobody to attach them.
      await connections.closeSplices(
        (c) => c.phase === 'pending',
        RELAY_CLOSE_CODE.HOST_OFFLINE,
        ''
      )
    }
    await alarm.reschedule()
  }
}
