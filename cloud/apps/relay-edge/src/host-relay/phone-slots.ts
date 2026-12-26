// The host's pool of splice slots and its connection budget: which slot a new phone lands in, and
// which connections give their place back when the host is full.
import type { CredentialReservation } from '../edge-backend'
import { edgeConfig, type Env } from '../env'
import { metric } from '../metrics'
import { reclaimable, slotCensus, type SlotDetail } from '../slot-census'
import { SPLICE_SLOTS, makeConnId, parseConnId } from '../splice-slot'
import type { Conn, Conns, HostConnections } from './host-connections'

const PICK_REMEMBERED_MS = 15_000

export class PhoneSlots {
  // Slots handed out recently whose phone hasn't authorized yet (in memory; a hint only).
  private recentPicks: { slot: number; at: number }[] = []

  constructor(
    private readonly env: Env,
    private readonly connections: Pick<
      HostConnections,
      'read' | 'save' | 'splice' | 'release' | 'ended'
    >
  ) {}

  // Picks the least-busy slot, so concurrent phones land in different objects. Ties go to a random
  // slot. Not a reservation: a slot can still hold several splices.
  async pick(relayHostId: string): Promise<string> {
    const now = Date.now()
    this.recentPicks = this.recentPicks.filter((p) => now - p.at < PICK_REMEMBERED_MS)
    const load = Array.from<number>({ length: SPLICE_SLOTS }).fill(0)
    for (const connId of Object.keys(await this.connections.read())) {
      const parsed = parseConnId(connId)
      if (parsed) {
        load[parsed.slot]++
      }
    }
    for (const p of this.recentPicks) {
      load[p.slot]++
    }
    const min = Math.min(...load)
    const candidates = load.flatMap((n, slot) => (n === min ? [slot] : []))
    const slot = candidates[Math.floor(Math.random() * candidates.length)]
    this.recentPicks.push({ slot, at: now })
    return makeConnId(relayHostId, slot)
  }

  // The picked phone authorized: from here its connection counts, not the pick.
  settlePick(connId: string): void {
    const picked = parseConnId(connId)
    const pickIndex = this.recentPicks.findIndex((p) => p.slot === picked?.slot)
    if (pickIndex !== -1) {
      this.recentPicks.splice(pickIndex, 1)
    }
  }

  // A splice object that was reset never reports its close. Ask before refusing on the budget.
  // The same call brings back what each live slot is doing; a splice object on an older version
  // ignores the argument and answers only true.
  // A failed call says nothing about the splice, so its entry stays; one still failing at a check a
  // silence timeout or more after the first goes, so a broken object cannot hold a slot for good.
  async pruneDead(ids: string[]): Promise<Map<string, SlotDetail>> {
    const { slotMetrics, slotReclaimSilentMs, silenceTimeoutMs } = edgeConfig(this.env)
    const detail = slotMetrics || slotReclaimSilentMs > 0
    const alive = await Promise.all(
      ids.map((id) =>
        this.connections
          .splice(id)
          .isAlive(id, detail)
          .catch(() => null)
      )
    )
    // Other phones came and went during the calls: change only these entries in what is stored now.
    const conns = await this.connections.read()
    const now = Date.now()
    const dead: [string, Conn][] = []
    let changed = false
    ids.forEach((id, i) => {
      const conn = conns[id]
      if (!conn) {
        return
      }
      const failing = alive[i] === null
      if (alive[i] || (failing && now - (conn.unansweredSince ?? now) < silenceTimeoutMs)) {
        if (failing === (conn.unansweredSince !== undefined)) {
          return
        }
        conns[id] = { ...conn, unansweredSince: failing ? now : undefined }
      } else {
        dead.push([id, conn])
        delete conns[id]
      }
      changed = true
    })
    if (changed) {
      await this.connections.save(conns)
    }
    await Promise.all(dead.map(([id, conn]) => this.connections.release(id, conn)))
    return new Map(
      ids.flatMap((id, i) => {
        const answer = alive[i]
        return typeof answer === 'object' && answer !== null ? [[id, answer] as const] : []
      })
    )
  }

  // Off by default. Closes the dialing device's own most silent splice, never another device's. The
  // splice object judges the silence again as it closes, so a phone that just spoke keeps its slot;
  // one on an older version lacks the method and the phone is refused as before. A lost answer may
  // hide a close that happened: stop there rather than close a second one. The phone is refused once,
  // and its next dial finds the closed splice dead and takes the slot.
  async reclaimOwn(
    reservation: CredentialReservation,
    conns: Conns,
    slots: Map<string, SlotDetail>
  ): Promise<boolean> {
    const silentForMs = edgeConfig(this.env).slotReclaimSilentMs
    if (silentForMs === 0) {
      return false
    }
    for (const id of reclaimable(reservation, conns, slots, silentForMs)) {
      const closed = await this.connections
        .splice(id)
        .closeIfSilent(id, silentForMs)
        .catch(() => null)
      if (closed === null) {
        return false
      }
      if (closed) {
        await this.connections.ended(id)
        return true
      }
    }
    return false
  }

  recordFull(
    outcome: 'refused' | 'reclaimed',
    reservation: CredentialReservation,
    conns: Conns,
    slots: Map<string, SlotDetail>,
    place: string | undefined
  ): void {
    const config = edgeConfig(this.env)
    if (!config.slotMetrics) {
      return
    }
    try {
      const { devices, extra } = slotCensus(
        reservation,
        conns,
        slots,
        config.slotReclaimSilentMs || config.silenceTimeoutMs
      )
      metric(this.env, 'slots_full', devices, outcome, extra, reservation.credentialKind, place)
    } catch {
      // Counting must never decide a phone's admission.
    }
  }
}
