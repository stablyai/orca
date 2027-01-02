// The host object as its own director (director.ts; dark, see director-config.ts): placing the host,
// and answering for its credentials and placement.
// Object backend only: the object's own assignment and credential tables are the answer.
import type { VerifyBody } from '../admin'
import { planDirectorAssign, type DirectorAsk } from '../director-assign'
import { directorConfig } from '../director-config'
import { edgeConfig, type Env } from '../env'
import type { FrontDoorConfirm, FrontDoorVerifyAnswer } from '../front-door-director'
import { metric } from '../metrics'
import { userIndexOps } from '../user-index'
import { verifiesHere, verifyCredential } from '../verify'
import type { ControlSockets } from './control-sockets'
import type { FrontDoorHold } from './front-door-hold'
import type { HostDatabase } from './host-database'
import type { HostErasure } from './host-erasure'
import type { HostOwnership } from './host-ownership'
import type { ObjectAlarm } from './object-alarm'
import type { UserIndexQueue } from './user-index-queue'

// The cell URL the director endpoints last handed out for this host (object KV, so no schema
// change; an erasure or sweep deletes it with everything else). Present also marks the host as
// natively assigned: from then on a legacy push for the same account on this cell keeps the
// object's devices (object-store.ts keepsHostData). Written by every native assign right after its
// assignment row, with no I/O between, so both commit together; nothing but an erasure or the
// sweep's wipe removes it.
export const DIRECTOR_URL_KEY = 'directorCellUrl'

export type DirectorAssignAnswer =
  | { outcome: 'assigned'; cellUrl: string; assignmentEpoch: number }
  | { outcome: 'frozen' | 'elsewhere' | 'unavailable' }
export type DirectorVerifyAnswer =
  | { outcome: 'verified'; cellUrl: string; assignmentEpoch: number }
  | { outcome: 'none' | 'not_here' }

type PlacementNeeds = {
  sockets: Pick<ControlSockets, 'active' | 'lastSeen'>
  database: Pick<HostDatabase, 'store' | 'pushed' | 'assignmentWritten'>
  userIndex: Pick<UserIndexQueue, 'indexedOwner' | 'queue'>
  frontDoor: Pick<FrontDoorHold, 'answers' | 'release'>
  ownership: Pick<HostOwnership, 'claim'>
  erasure: Pick<HostErasure, 'marked'>
  alarm: Pick<ObjectAlarm, 'reschedule'>
}

export class DirectorPlacement {
  constructor(
    private readonly storage: DurableObjectStorage,
    private readonly env: Env,
    private readonly needs: PlacementNeeds
  ) {}

  // The URL the host was last handed; undefined when it was never natively assigned.
  handedUrl(): Promise<string | undefined> {
    return this.storage.get<string>(DIRECTOR_URL_KEY)
  }

  async assign(ask: DirectorAsk): Promise<DirectorAssignAnswer> {
    const { sockets, database, userIndex, frontDoor, ownership, alarm } = this.needs
    const { backend, cellId, silenceTimeoutMs } = edgeConfig(this.env)
    if (backend !== 'object') {
      return { outcome: 'unavailable' }
    }
    const handedUrl = await this.handedUrl()
    const current = database.store.assignment()
    const director = directorConfig(this.env)
    const takeBack = director?.takeBack ?? false
    const updatedAt = database.store.assignmentUpdatedAt()
    const servedUrls = [director?.edgeUrl, director?.frontDoorUrl].filter(
      (url): url is string => typeof url === 'string'
    )
    // A silent control does not count: a computer that lost power and restarted must be able to take
    // its country's URL, as the recorded one may be blocked where it is now.
    const now = Date.now()
    const live = sockets.active()
    const connected =
      live !== null &&
      now - Math.max(sockets.lastSeen(live.ws, live.a), live.a.activeAt ?? 0) <= silenceTimeoutMs
    const plan = planDirectorAssign({
      current,
      handedUrl,
      servedUrls,
      connected,
      frozen: database.store.frozen(),
      cellId,
      ask,
      takeBack,
      updatedAt,
      now
    })
    if (plan.outcome === 'claim') {
      const { cellUrl } = plan
      metric(this.env, 'director', 1, 'assign:owner_claim')
      return { outcome: 'assigned', cellUrl, assignmentEpoch: await ownership.claim(ask, now) }
    }
    if (plan.outcome !== 'assign') {
      if (plan.outcome === 'elsewhere') {
        metric(this.env, 'director', 1, 'assign:elsewhere')
      }
      return { outcome: plan.outcome }
    }
    const takingBack = current !== null && current.cellId !== cellId
    // Erasure index (user-index.ts): the first director-native answer for this host (a new
    // object, or a row a legacy push left); an account switch is queued with its transfer
    // (HostOwnership.settle), so a mere ask never unlists the owner. Queued before the assignment
    // is written, so an interrupted assign can leave an extra entry but never a missing one; the
    // alarm sends it, never this request.
    // A take-back too: the row may have changed hands while the host was away, and an add is idempotent.
    // The user this object last indexed is kept apart from the row and removed when it is not the
    // asker (a remove of a user the index never held changes nothing).
    // Off unless the director endpoints are configured: production reads and writes nothing.
    if (director) {
      const indexedOwner = await userIndex.indexedOwner()
      if (handedUrl === undefined || takingBack || indexedOwner !== ask.userId) {
        await userIndex.queue(ask.relayHostId, ask.userId, userIndexOps(ask.userId, [indexedOwner]))
      }
    }
    if (plan.write) {
      const { userId, relayHostId } = ask
      const result = await database.store.applyAssignment({
        userId,
        relayHostId,
        cellId,
        assignmentEpoch: plan.assignmentEpoch,
        ...(plan.write.wipe ? { devices: [] } : {})
      })
      database.assignmentWritten()
      if (result.outcome !== 'applied') {
        return { outcome: 'unavailable' }
      }
      if (takingBack) {
        metric(this.env, 'director', 1, 'assign:take_back')
      }
    } else {
      // The planner refuses a frozen host, so a row left here is an abandoned export's, lapsed.
      database.store.clearExport()
    }
    if (handedUrl !== plan.cellUrl) {
      await this.storage.put(DIRECTOR_URL_KEY, plan.cellUrl)
    }
    await frontDoor.release()
    // Arms the daily sweep on a newly placed object (and the index write's first attempt).
    await alarm.reschedule()
    return { outcome: 'assigned', cellUrl: plan.cellUrl, assignmentEpoch: plan.assignmentEpoch }
  }

  // Read-only. An object that never held a host answers before any schema is created (pushed()
  // reads sqlite_master).
  async verify(body: VerifyBody, fallbackCellUrl: string): Promise<DirectorVerifyAnswer> {
    const { database, erasure } = this.needs
    const { backend, cellId } = edgeConfig(this.env)
    if (backend !== 'object') {
      return { outcome: 'not_here' }
    }
    if (!database.pushed()) {
      return (await erasure.marked()) ? { outcome: 'none' } : { outcome: 'not_here' }
    }
    if (!verifiesHere(database.store, cellId, body.relayHostId)) {
      return { outcome: 'not_here' }
    }
    const result = await verifyCredential(database.store, cellId, body)
    if (result.outcome !== 'verified') {
      return result
    }
    const cellUrl = (await this.handedUrl()) ?? fallbackCellUrl
    return { outcome: 'verified', cellUrl, assignmentEpoch: result.assignmentEpoch }
  }

  // Read-only: the host's current placement here, for the account asking, or nothing; it never
  // places or re-epochs a host.
  async confirmAtFrontDoor(ask: {
    userId: string
    relayHostId: string
  }): Promise<FrontDoorConfirm> {
    const answers = await this.needs.frontDoor.answers(ask.relayHostId)
    if (answers !== 'yes') {
      return { outcome: answers }
    }
    const current = this.needs.database.store.assignment()
    if (!current || current.userId !== ask.userId) {
      return { outcome: 'not_here' }
    }
    return { outcome: 'confirmed', assignmentEpoch: current.assignmentEpoch }
  }

  async verifyAtFrontDoor(
    body: VerifyBody,
    fallbackCellUrl: string
  ): Promise<FrontDoorVerifyAnswer> {
    const answers = await this.needs.frontDoor.answers(body.relayHostId)
    if (answers !== 'yes') {
      return { outcome: answers }
    }
    return this.verify(body, fallbackCellUrl)
  }
}
