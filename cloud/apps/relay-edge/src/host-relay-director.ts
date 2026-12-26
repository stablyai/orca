// HostRelay RPCs for the edge-native director endpoints (director.ts; dark, see director-config.ts).
// Object backend only: the object's own assignment and credential tables are the answer.
import type { VerifyBody } from './admin'
import { planDirectorAssign, type DirectorAsk } from './director-assign'
import type { FrontDoorConfirm, FrontDoorVerifyAnswer } from './front-door-director'
import { HostRelayPhones } from './host-relay-phones'
import { verifiesHere, verifyCredential } from './verify'
import { directorConfig } from './director-config'
import { metric } from './metrics'
import {
  USER_INDEX_OWNER_KEY,
  USER_INDEX_PENDING_KEY,
  afterFailure,
  mergePending,
  userIndexOps,
  type UserIndexOp,
  type UserIndexPending
} from './user-index'

// The cell URL the director endpoints last handed out for this host (object KV, so no schema
// change; an erasure or sweep deletes it with everything else). Present also marks the host as
// natively assigned: from then on a legacy push for the same account on this cell keeps the
// object's devices (object-store.ts keepsHostData). Written by every native assign right after its
// assignment row, with no I/O between, so both commit together; nothing but an erasure or the
// sweep's wipe removes it.
export const DIRECTOR_URL_KEY = 'directorCellUrl'
// Set when the director drains or exports the host (it is taking the host away), cleared by its
// next assignment of the host. While set, the front door confirms nothing (front-door-director.ts):
// a desktop or phone that cannot reach the director must not undo a move by coming straight back.
export const FRONT_DOOR_HOLD_KEY = 'frontDoorHold'
// Left alone by an erasure of the host held here, not mid-move (adminErase), and kept by a repeat
// erase and the sweep's wipe of the emptied object: its credentials lived only in this
// object, so every resume token for it is dead and /v1/resolve can refuse it (401, as the legacy
// director answers an erased host) instead of a retry phones poll forever. Inert once the host is
// pushed again (directorVerify reads it only on an object holding no assignment).
export const ERASED_KEY = 'erased'

export type DirectorAssignAnswer =
  | { outcome: 'assigned'; cellUrl: string; assignmentEpoch: number }
  | { outcome: 'frozen' | 'elsewhere' | 'unavailable' }
export type DirectorVerifyAnswer = { outcome: 'verified'; cellUrl: string; assignmentEpoch: number } | { outcome: 'none' | 'not_here' }

export abstract class HostRelayDirector extends HostRelayPhones {
  // POST /v1/assign: the Worker verified the relay JWT and that it names this host.
  async directorAssign(ask: DirectorAsk): Promise<DirectorAssignAnswer> {
    if (this.config.backend !== 'object') { return { outcome: 'unavailable' } }
    const cellId = this.config.cellId
    const handedUrl = await this.ctx.storage.get<string>(DIRECTOR_URL_KEY)
    const current = this.store.assignment()
    const director = directorConfig(this.env)
    const takeBack = director?.takeBack ?? false
    const updatedAt = this.store.assignmentUpdatedAt()
    const servedUrls = [director?.edgeUrl, director?.frontDoorUrl].filter((url): url is string => typeof url === 'string')
    // A silent control does not count: a computer that lost power and restarted must be able to take
    // its country's URL, as the recorded one may be blocked where it is now.
    const now = Date.now()
    const live = this.activeControl()
    const connected = live !== null && now - Math.max(this.lastSeen(live.ws, live.a), live.a.activeAt ?? 0) <= this.config.silenceTimeoutMs
    const plan = planDirectorAssign({ current, handedUrl, servedUrls, connected, frozen: this.store.frozen(), cellId, ask, takeBack, updatedAt, now })
    if (plan.outcome !== 'assign') {
      if (plan.outcome === 'elsewhere') { metric(this.env, 'director', 1, 'assign:elsewhere') }
      return { outcome: plan.outcome }
    }
    const takingBack = current !== null && current.cellId !== cellId
    // Erasure index (user-index.ts): the first director-native answer for this host (a new
    // object, or a row a legacy push left) and an account switch. Queued before the assignment
    // is written, so an interrupted assign can leave an extra entry but never a missing one; the
    // alarm sends it, never this request.
    // A take-back too: the row may have changed hands while the host was away, and an add is idempotent.
    // A legacy write changes the row's user without passing here, so the user this object last
    // indexed is kept apart from the row; both are removed when they are not the asker (a remove
    // of a user the index never held changes nothing).
    // Off unless the director endpoints are configured: production reads and writes nothing.
    if (director) {
      const indexedOwner = await this.ctx.storage.get<string>(USER_INDEX_OWNER_KEY)
      if (handedUrl === undefined || takingBack || current?.userId !== ask.userId || indexedOwner !== ask.userId) {
        await this.queueUserIndex(ask.relayHostId, ask.userId, userIndexOps(ask.userId, [indexedOwner, current?.userId]))
      }
    }
    if (plan.write) {
      const { userId, relayHostId } = ask
      const result = await this.store.applyAssignment({
        userId,
        relayHostId,
        cellId,
        assignmentEpoch: plan.assignmentEpoch,
        ...(plan.write.wipe ? { devices: [] } : {})
      })
      this.pushedCache = null
      if (result.outcome !== 'applied') { return { outcome: 'unavailable' } }
      if (takingBack) { metric(this.env, 'director', 1, 'assign:take_back') }
    } else {
      // The planner refuses a frozen host, so a row left here is an abandoned export's, lapsed.
      this.store.clearExport()
    }
    if (handedUrl !== plan.cellUrl) { await this.ctx.storage.put(DIRECTOR_URL_KEY, plan.cellUrl) }
    await this.releaseFrontDoor()
    // Arms the daily sweep on a newly placed object (and the index write's first attempt).
    await this.reschedule()
    return { outcome: 'assigned', cellUrl: plan.cellUrl, assignmentEpoch: plan.assignmentEpoch }
  }

  // POST /v1/resolve (kind 'resume') and the invite move (kind 'invite'): read-only. An object that
  // never held a host answers before any schema is created (pushed() reads sqlite_master).
  async directorVerify(body: VerifyBody, fallbackCellUrl: string): Promise<DirectorVerifyAnswer> {
    const cellId = this.config.cellId
    if (this.config.backend !== 'object') { return { outcome: 'not_here' } }
    if (!this.pushed()) { return (await this.erasedMarker()) ? { outcome: 'none' } : { outcome: 'not_here' } }
    if (!verifiesHere(this.store, cellId, body.relayHostId)) { return { outcome: 'not_here' } }
    const result = await verifyCredential(this.store, cellId, body)
    if (result.outcome !== 'verified') { return result }
    const cellUrl = (await this.ctx.storage.get<string>(DIRECTOR_URL_KEY)) ?? fallbackCellUrl
    return { outcome: 'verified', cellUrl, assignmentEpoch: result.assignmentEpoch }
  }

  // POST /v1/assign through a front door (front-door-director.ts): read-only. The host's current
  // placement here, for the account asking, or nothing; it never places or re-epochs a host.
  async frontDoorConfirm(ask: { userId: string; relayHostId: string }): Promise<FrontDoorConfirm> {
    const answers = await this.frontDoorAnswers(ask.relayHostId)
    if (answers !== 'yes') { return { outcome: answers } }
    const current = this.store.assignment()
    if (!current || current.userId !== ask.userId) { return { outcome: 'not_here' } }
    return { outcome: 'confirmed', assignmentEpoch: current.assignmentEpoch }
  }

  // POST /v1/resolve through a front door: as the director's resume check, unless the director is
  // taking the host away.
  async frontDoorVerify(body: VerifyBody, fallbackCellUrl: string): Promise<FrontDoorVerifyAnswer> {
    const answers = await this.frontDoorAnswers(body.relayHostId)
    if (answers !== 'yes') { return { outcome: answers } }
    return this.directorVerify(body, fallbackCellUrl)
  }

  protected async erasedMarker(): Promise<boolean> {
    return (await this.ctx.storage.get<boolean>(ERASED_KEY)) === true
  }

  // The director's drain or export of the host: hold the front door until its next assignment.
  // Never on an object that holds no host (a drain must not give it storage).
  protected async holdFrontDoor(): Promise<void> {
    if (this.pushed()) { await this.ctx.storage.put(FRONT_DOOR_HOLD_KEY, true) }
  }

  // Read first, so an assignment that finds no hold (the steady state) writes nothing.
  protected async releaseFrontDoor(): Promise<void> {
    if (this.pushed() && (await this.ctx.storage.get<boolean>(FRONT_DOOR_HOLD_KEY)) !== undefined) {
      await this.ctx.storage.delete(FRONT_DOOR_HOLD_KEY)
    }
  }

  // A host placed here by the director, not moving away (frozen) and not being taken away (held).
  // 'held': the director is taking the host away (reported apart, so a stuck hold is visible).
  private async frontDoorAnswers(relayHostId: string): Promise<'yes' | 'not_here' | 'held'> {
    if (this.config.backend !== 'object' || !this.pushed() || !verifiesHere(this.store, this.config.cellId, relayHostId)) { return 'not_here' }
    return (await this.ctx.storage.get<boolean>(FRONT_DOOR_HOLD_KEY)) === true ? 'held' : 'yes'
  }

  // Only called with the director endpoints configured (directorAssign).
  // The marker first: stopped between the two writes, the owner stays unstamped and the next
  // assign queues the same writes again; the other order would lose them.
  private async queueUserIndex(relayHostId: string, userId: string, ops: Record<string, UserIndexOp>): Promise<void> {
    const pending = await this.ctx.storage.get<UserIndexPending>(USER_INDEX_PENDING_KEY)
    await this.ctx.storage.put(USER_INDEX_PENDING_KEY, mergePending(pending, relayHostId, ops, Date.now()))
    await this.ctx.storage.put(USER_INDEX_OWNER_KEY, userId)
  }

  // From the alarm: sends what is pending and due; keeps what the index did not acknowledge.
  // Director off: nothing is read (a marker left from a time it was on waits for it).
  // Other events can run while the calls are out, so the marker is read again before the update
  // and an op queued meanwhile is never dropped.
  protected async flushUserIndex(now: number): Promise<void> {
    if (!directorConfig(this.env)) { return }
    const pending = await this.ctx.storage.get<UserIndexPending>(USER_INDEX_PENDING_KEY)
    if (!pending || pending.retryAt > now) { return }
    const namespace = this.env.USER_HOSTS
    const acked: Record<string, UserIndexOp> = {}
    for (const [userId, op] of Object.entries(pending.ops)) {
      if (!namespace) { break }
      try {
        const index = namespace.get(namespace.idFromName(userId))
        await (op === 'add' ? index.add(pending.relayHostId) : index.remove(pending.relayHostId))
        acked[userId] = op
      } catch {
        // Retried below.
      }
    }
    const failed = Object.entries(pending.ops).some(([userId, op]) => acked[userId] !== op)
    metric(this.env, 'user_index', 1, failed ? (namespace ? 'retry' : 'unbound') : 'ok')
    const latest = await this.ctx.storage.get<UserIndexPending>(USER_INDEX_PENDING_KEY)
    if (!latest) { return }
    const remaining = Object.fromEntries(Object.entries(latest.ops).filter(([userId, op]) => latest.relayHostId !== pending.relayHostId || acked[userId] !== op))
    if (Object.keys(remaining).length === 0) {
      await this.ctx.storage.delete(USER_INDEX_PENDING_KEY)
      return
    }
    await this.ctx.storage.put(USER_INDEX_PENDING_KEY, failed ? afterFailure(latest, remaining, now) : { ...latest, ops: remaining })
  }
}
