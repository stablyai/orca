// The legacy director's admin operations on the host (admin.ts; the Worker verified the signed
// request): assign, export, erase, drain, verify and inspect.
// Every op records its token's jti before it runs (admin-jti.ts), so a copy of the token is
// refused 409 even while the first call is still in flight. `replay` is null for tokens
// without a jti (transitional) and undefined from a Worker deployed before this field.
import { RELAY_CLOSE_CODE } from '../../../../packages/relay-contract/src/close-codes'
import type {
  AssignBody,
  DeviceRow,
  InspectBody,
  InspectResult,
  VerifyBody,
  VerifyResult
} from '../admin'
import {
  ADMIN_JTI_KEY,
  admitJti,
  type AdminReplayGuard,
  type ReplayRefusal,
  type SeenJtis
} from '../admin-jti'
import { directorConfig } from '../director-config'
import { edgeConfig, type Env } from '../env'
import { inspectHost } from '../inspect'
import { metric } from '../metrics'
import type { AssignResult, StoredAssignment } from '../object-store'
import { verifiesHere, verifyCredential } from '../verify'
import type { ControlDepartures } from './control-departures'
import type { ControlLiveness } from './control-liveness'
import type { ControlSockets } from './control-sockets'
import type { DirectorPlacement } from './director-placement'
import type { FrontDoorHold } from './front-door-hold'
import type { HostConnections } from './host-connections'
import type { HostDatabase } from './host-database'
import type { HostErasure } from './host-erasure'
import type { HostOwnership } from './host-ownership'
import type { ObjectAlarm } from './object-alarm'

type DirectorOwned = { outcome: 'director_owned' }
type Refused = ReplayRefusal | DirectorOwned
export type ExportAnswer =
  | Refused
  | { outcome: 'busy' | 'mismatch' }
  | { outcome: 'exported'; assignment: StoredAssignment | null; devices: DeviceRow[] }
export type EraseAnswer = { outcome: 'erased' | 'busy' | 'mismatch' | ReplayRefusal['outcome'] }
export type DrainAnswer = Refused | { outcome: 'idle' } | { outcome: 'drained'; controls: number }

type AdminNeeds = {
  sockets: Pick<ControlSockets, 'controls' | 'live' | 'send' | 'close'>
  departures: Pick<ControlDepartures, 'record'>
  liveness: Pick<ControlLiveness, 'closeSilent'>
  database: Pick<HostDatabase, 'store' | 'pushed' | 'assignmentWritten'>
  connections: Pick<HostConnections, 'closeAllSplices'>
  placement: Pick<DirectorPlacement, 'handedUrl'>
  frontDoor: Pick<FrontDoorHold, 'hold' | 'release'>
  ownership: Pick<HostOwnership, 'awaitsProof' | 'claimPushed' | 'forget'>
  erasure: Pick<HostErasure, 'marked' | 'wipe'>
  alarm: Pick<ObjectAlarm, 'reschedule'>
}

export class HostAdmin {
  constructor(
    private readonly storage: DurableObjectStorage,
    private readonly env: Env,
    private readonly needs: AdminNeeds
  ) {}

  async assign(
    body: AssignBody,
    replay?: AdminReplayGuard | null
  ): Promise<AssignResult | Refused> {
    const { sockets, database, connections, placement, frontDoor, ownership, alarm } = this.needs
    if (this.directorOwned('assign')) {
      return { outcome: 'director_owned' }
    }
    const refused = await this.claimJti(replay)
    if (refused) {
      return refused
    }
    // Read before the write, with nothing but storage awaited in between: the object's input gate
    // keeps any other call (a native assign) from running between the read and the write.
    const native = (await placement.handedUrl()) !== undefined
    const kept = body.devices !== undefined && database.store.keepsHostData(body, native)
    const result = await database.store.applyAssignment(body, undefined, { native })
    if (result.outcome === 'owner_conflict') {
      if (body.cellId !== edgeConfig(this.env).cellId) {
        // This account was placed elsewhere: whatever it waited for here is void.
        await ownership.forget(body.userId)
        return result
      }
      // Taken as far as the director is concerned: its row must name the epoch the desktop, once
      // it proves the host key, says hello with.
      await ownership.claimPushed(body)
      metric(this.env, 'director', 1, 'legacy_assign:owner_claim')
      return { outcome: 'applied', assignmentEpoch: body.assignmentEpoch }
    }
    database.assignmentWritten()
    const placed = result.outcome === 'applied' || result.outcome === 'unchanged'
    if (kept && placed) {
      metric(this.env, 'director', 1, 'legacy_assign:devices_kept')
    }
    if (placed) {
      await frontDoor.release()
    }
    if (result.outcome === 'applied' && body.cellId !== edgeConfig(this.env).cellId) {
      // Moved away: like an old cell, send the desktop and its phones back to the director.
      for (const ws of sockets.controls()) {
        sockets.close(ws, RELAY_CLOSE_CODE.WRONG_CELL, 'host moved')
      }
      await connections.closeAllSplices(RELAY_CLOSE_CODE.WRONG_CELL, 'host moved')
    }
    // Arms the daily sweep for objects that have not been woken since it existed.
    await alarm.reschedule()
    return result
  }

  // The director's move away: refused while the desktop is connected (it alone can change
  // devices); otherwise the host is frozen (hello and phones get WRONG_CELL) and snapshotted.
  // Only for the account that holds the host. `userId` is absent from a Worker or director deployed
  // before it was sent: busy, which that director retries (a 400 would count as an edge outage).
  async export(
    replay: AdminReplayGuard | null | undefined,
    userId: string | undefined
  ): Promise<ExportAnswer> {
    const { sockets, liveness, database, connections, frontDoor, ownership, alarm } = this.needs
    if (this.directorOwned('export')) {
      return { outcome: 'director_owned' }
    }
    const refused = await this.claimJti(replay)
    if (refused) {
      return refused
    }
    if (userId === undefined) {
      return { outcome: 'busy' }
    }
    const assignment = database.store.assignment()
    if (assignment && assignment.userId !== userId) {
      // An unproven push's devices never left the director: nothing here to take back.
      return (await ownership.awaitsProof(userId))
        ? { outcome: 'exported', assignment: null, devices: [] }
        : { outcome: 'mismatch' }
    }
    await liveness.closeSilent()
    if (sockets.live().length > 0) {
      return { outcome: 'busy' }
    }
    const devices = database.store.freezeForExport()
    await frontDoor.hold()
    await connections.closeAllSplices(RELAY_CLOSE_CODE.WRONG_CELL, 'host moving')
    await alarm.reschedule()
    return { outcome: 'exported', assignment, devices }
  }

  // Erasure: refused while the host is live, as today's guard; otherwise every byte of the object goes
  // but the bare erased marker (HostErasure): set when the host was held here and not mid-move,
  // kept by a repeat erase of the emptied object.
  // An erasure wipes the recorded jti with everything else: a copy of the token then finds an
  // empty object, and erasing it again changes nothing.
  async erase(userId: string, replay?: AdminReplayGuard | null): Promise<EraseAnswer> {
    const { sockets, liveness, database, erasure, ownership } = this.needs
    const refused = await this.claimJti(replay)
    if (refused) {
      return refused
    }
    const assignment = database.store.assignment()
    // Another account now holds this machine's object; its move on wiped the earlier account's data.
    if (assignment && assignment.userId !== userId) {
      await ownership.forget(userId)
      return { outcome: 'mismatch' }
    }
    await liveness.closeSilent()
    if (sockets.live().length > 0 || database.store.activeBases() > 0) {
      return { outcome: 'busy' }
    }
    await erasure.wipe(
      assignment
        ? assignment.cellId === edgeConfig(this.env).cellId && !database.store.frozen()
        : await erasure.marked()
    )
    return { outcome: 'erased' }
  }

  // The director takes the host off the edge: every control gets the lease-expiry drain (the
  // desktop re-asks the director), and goes through the same path as that expiry. The assignment,
  // devices and splices are left as they are.
  async drain(replay?: AdminReplayGuard | null): Promise<DrainAnswer> {
    const { sockets, departures, liveness, database, frontDoor } = this.needs
    if (this.directorOwned('drain')) {
      return { outcome: 'director_owned' }
    }
    await liveness.closeSilent()
    const controls = sockets.live()
    // An idle drain of a host nobody pushed changes nothing and must not give the object storage,
    // so its jti is not recorded; a copy of that token can at most drain a control that arrived
    // since, which sends the desktop back to the director once.
    const refused = controls.length > 0 || database.pushed() ? await this.claimJti(replay) : null
    if (refused) {
      return refused
    }
    await frontDoor.hold()
    if (controls.length === 0) {
      return { outcome: 'idle' }
    }
    for (const ws of controls) {
      sockets.send(ws, { type: 'drain', graceMs: 0, recovery: 'resolve-director' })
      sockets.close(ws, RELAY_CLOSE_CODE.DRAINING, 'host leaving edge')
      await departures.record(ws, RELAY_CLOSE_CODE.DRAINING, '')
    }
    return { outcome: 'drained', controls: controls.length }
  }

  // The director's phone credential check (/v1/resolve, the invite move): read-only (verify.ts). An
  // object that never held a host (pushed() reads sqlite_master, so no schema is created) or does
  // not hold this one answers before the jti is recorded and writes nothing; otherwise the jti is
  // its only write.
  async verify(
    body: VerifyBody,
    replay?: AdminReplayGuard | null
  ): Promise<VerifyResult | ReplayRefusal> {
    const { database } = this.needs
    const { cellId } = edgeConfig(this.env)
    if (!database.pushed() || !verifiesHere(database.store, cellId, body.relayHostId)) {
      return { outcome: 'not_here' }
    }
    const refused = await this.claimJti(replay)
    if (refused) {
      return refused
    }
    return await verifyCredential(database.store, cellId, body)
  }

  // The director's census read (inspect.ts): read-only, like verify. An object nobody pushed
  // (pushed() reads sqlite_master, so no schema is created) answers none before the jti is
  // recorded and writes nothing. Otherwise it records the jti, and the first store access in a
  // fresh isolate may stamp the schema version (openSchema, idempotent, as for verify); neither
  // changes the host's state. Never refused under DIRECTOR_TAKE_BACK: it changes no placement.
  async inspect(
    body: InspectBody,
    replay?: AdminReplayGuard | null
  ): Promise<InspectResult | ReplayRefusal> {
    const { database } = this.needs
    if (!database.pushed()) {
      return { outcome: 'none' }
    }
    const refused = await this.claimJti(replay)
    if (refused) {
      return refused
    }
    return inspectHost(database.store, edgeConfig(this.env).cellId, body)
  }

  // DIRECTOR_TAKE_BACK on: this object is the host's only director, so the legacy director's
  // placement writes (an assign, an export before a move away) and its drains are refused before
  // they touch anything. Its evacuation and fence workers can then never overwrite or undo a
  // take-back, nor keep sending the host's desktop back to a director that would only re-place it here.
  private directorOwned(op: 'assign' | 'export' | 'drain'): boolean {
    if (!directorConfig(this.env)?.takeBack) {
      return false
    }
    metric(this.env, 'director', 1, `legacy_${op}:refused`)
    return true
  }

  private async claimJti(
    replay: AdminReplayGuard | null | undefined
  ): Promise<ReplayRefusal | null> {
    if (!replay) {
      return null
    }
    // Only storage calls between the read and the write: no other event runs in between.
    const { outcome, seen } = admitJti(
      await this.storage.get<SeenJtis>(ADMIN_JTI_KEY),
      replay,
      Date.now()
    )
    if (outcome !== 'fresh') {
      return { outcome }
    }
    await this.storage.put(ADMIN_JTI_KEY, seen)
    return null
  }
}
