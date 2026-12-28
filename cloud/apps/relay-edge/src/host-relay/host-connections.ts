// The host's phone connections: which are waiting or spliced, and the splice objects that hold them.
import type { CredentialReservation } from '../edge-backend'
import type { Env } from '../env'
import { parseConnId } from '../splice-slot'
import type { HostDatabase } from './host-database'

const CONNS_KEY = 'conns'

export type Conn = {
  phase: 'pending' | 'active'
  generation: number
  connTicket?: string
  reservation: CredentialReservation
  // At the cap its splice object failed to answer, and has not answered since (PhoneSlots.pruneDead).
  unansweredSince?: number
}
export type Conns = Record<string, Conn>

export class HostConnections {
  // Avoids repeating the storage read across allocate/authorize/confirm/reschedule.
  private cached: Conns | null = null

  constructor(
    private readonly storage: DurableObjectStorage,
    private readonly env: Env,
    private readonly database: Pick<HostDatabase, 'backend'>
  ) {}

  async read(): Promise<Conns> {
    if (this.cached === null) {
      this.cached = (await this.storage.get<Conns>(CONNS_KEY)) ?? {}
    }
    return { ...this.cached }
  }

  async save(conns: Conns): Promise<void> {
    const snapshot = { ...conns }
    try {
      await this.storage.put(CONNS_KEY, snapshot)
      this.cached = snapshot
    } catch (error) {
      this.cached = null
      throw error
    }
  }

  forget(): void {
    this.cached = null
  }

  splice(connId: string) {
    const object = parseConnId(connId)?.object ?? connId
    return this.env.SPLICE_RELAY.get(this.env.SPLICE_RELAY.idFromName(object))
  }

  // Best effort: the connection's basis is deactivated, then an unspent invite's reservation goes
  // back (cooldown). In that order: while the basis is active, the computer can still install with
  // the invite that the next dial would get.
  async release(connId: string, conn: Conn): Promise<void> {
    const { backend } = this.database
    try {
      // Pending ones too: a basis is written before its connection is saved as active.
      await backend.deactivateBasis(connId)
      await backend.failReservation(conn.reservation)
    } catch {
      // The reservation's own lease ends it.
    }
  }

  // Its splice object reported the connection's end.
  async ended(connId: string): Promise<void> {
    const conns = await this.read()
    const conn = conns[connId]
    if (!conn) {
      return
    }
    delete conns[connId]
    await this.save(conns)
    await this.release(connId, conn)
  }

  async closeSplices(filter: (c: Conn) => boolean, code: number, reason: string): Promise<void> {
    const conns = await this.read()
    const ids = Object.keys(conns).filter((id) => filter(conns[id]))
    if (ids.length === 0) {
      return
    }
    await Promise.all(
      ids.map((id) =>
        this.splice(id)
          .closeSplice(id, code, reason)
          .catch(() => {})
      )
    )
    // Re-read: other phones came and went during the calls. One gone by now was released already.
    const current = await this.read()
    const closed = ids.flatMap((id) => (current[id] ? [[id, current[id]] as const] : []))
    if (closed.length === 0) {
      return
    }
    for (const [id] of closed) {
      delete current[id]
    }
    await this.save(current)
    await Promise.all(closed.map(([id, conn]) => this.release(id, conn)))
  }

  closeAllSplices(code: number, reason: string): Promise<void> {
    return this.closeSplices(() => true, code, reason)
  }
}
