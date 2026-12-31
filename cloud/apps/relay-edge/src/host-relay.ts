// One Durable Object per relay host. Owns the host control socket, the session (generation,
// resume secret, orphan grace), the host's connection bookkeeping and its credential commands.
// Phone connections and their host data sockets live in a pool of SpliceRelay objects (one per
// slot, reused across connects), so a flooding phone cannot reset this one and a connect never
// creates a new object. The control socket uses the Hibernation API; durable state lives in object
// storage; credentials and assignments are the relay's Postgres tables, through Hyperdrive.
// This class is the object's entry points (RPC, sockets, alarm); each concern behind them has an
// owner in host-relay/.
import { DurableObject } from 'cloudflare:workers'
import { RELAY_CLOSE_CODE } from '../../../packages/relay-contract/src/close-codes'
import {
  RELAY_CLIENT_KEEPALIVE_ACK_FRAME,
  RELAY_CLIENT_KEEPALIVE_FRAME,
  parseRelayHostCapabilities
} from '../../../packages/relay-contract/src/control-messages'
import { RELAY_PROTOCOL_LIMITS } from '../../../packages/relay-contract/src/protocol-limits'
import type { AssignBody, InspectBody, InspectResult, VerifyBody, VerifyResult } from './admin'
import type { AdminReplayGuard, ReplayRefusal } from './admin-jti'
import type { DirectorAsk } from './director-assign'
import { edgeConfig, type EdgeClaims, type Env } from './env'
import type { FrontDoorConfirm, FrontDoorVerifyAnswer } from './front-door-director'
import { ControlDepartures } from './host-relay/control-departures'
import { ControlFrames } from './host-relay/control-frames'
import { ControlHandshake } from './host-relay/control-handshake'
import { ControlLiveness } from './host-relay/control-liveness'
import { ControlSockets } from './host-relay/control-sockets'
import { CredentialCommands } from './host-relay/credential-commands'
import {
  DirectorPlacement,
  type DirectorAssignAnswer,
  type DirectorVerifyAnswer
} from './host-relay/director-placement'
import { FrontDoorHold } from './host-relay/front-door-hold'
import {
  HostAdmin,
  type DrainAnswer,
  type EraseAnswer,
  type ExportAnswer
} from './host-relay/host-admin'
import { HostConnections } from './host-relay/host-connections'
import { HostDatabase } from './host-relay/host-database'
import { HostErasure } from './host-relay/host-erasure'
import { HostOwnership } from './host-relay/host-ownership'
import { HostSession } from './host-relay/host-session'
import { ObjectAlarm } from './host-relay/object-alarm'
import {
  PhoneAdmission,
  type AuthorizeResult,
  type ConfirmResult
} from './host-relay/phone-admission'
import { PhoneSlots } from './host-relay/phone-slots'
import { SweepSchedule } from './host-relay/sweep-schedule'
import { UserIndexQueue } from './host-relay/user-index-queue'

export class HostRelay extends DurableObject<Env> {
  private readonly sockets: ControlSockets
  private readonly database: HostDatabase
  private readonly session: HostSession
  private readonly connections: HostConnections
  private readonly sweepSchedule: SweepSchedule
  private readonly userIndex: UserIndexQueue
  private readonly objectAlarm: ObjectAlarm
  private readonly departures: ControlDepartures
  private readonly liveness: ControlLiveness
  private readonly handshake: ControlHandshake
  private readonly frames: ControlFrames
  private readonly slots: PhoneSlots
  private readonly phones: PhoneAdmission
  private readonly erasure: HostErasure
  private readonly placement: DirectorPlacement
  private readonly admin: HostAdmin

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    // Answered by the runtime while the object sleeps: no wake, no alarm, no duration.
    ctx.setWebSocketAutoResponse(
      new WebSocketRequestResponsePair(
        RELAY_CLIENT_KEEPALIVE_FRAME,
        RELAY_CLIENT_KEEPALIVE_ACK_FRAME
      )
    )
    const { storage } = ctx
    const sockets = (this.sockets = new ControlSockets(ctx, env))
    const database = (this.database = new HostDatabase(storage, env))
    const session = (this.session = new HostSession(storage))
    const connections = (this.connections = new HostConnections(storage, env, database))
    const sweepSchedule = (this.sweepSchedule = new SweepSchedule(storage))
    const userIndex = (this.userIndex = new UserIndexQueue(storage, env))
    const alarm = (this.objectAlarm = new ObjectAlarm(storage, env, {
      sockets,
      connections,
      session,
      sweepSchedule,
      userIndex
    }))
    const departures = (this.departures = new ControlDepartures(env, {
      sockets,
      session,
      connections,
      alarm
    }))
    const liveness = (this.liveness = new ControlLiveness(env, { sockets, departures, alarm }))
    const frontDoor = new FrontDoorHold(storage, env, database)
    const ownership = new HostOwnership(storage, env, { database, userIndex, frontDoor })
    const handshake = (this.handshake = new ControlHandshake(env, {
      sockets,
      database,
      ownership,
      session,
      connections,
      alarm
    }))
    const commands = new CredentialCommands(sockets, database)
    this.frames = new ControlFrames(env, { sockets, handshake, commands, alarm })
    const slots = (this.slots = new PhoneSlots(env, connections))
    this.phones = new PhoneAdmission(env, {
      sockets,
      liveness,
      database,
      session,
      connections,
      slots,
      alarm
    })
    const erasure = (this.erasure = new HostErasure(storage, env, {
      sockets,
      database,
      ownership,
      sweepSchedule,
      memory: [database, connections, session, sweepSchedule]
    }))
    const placement = (this.placement = new DirectorPlacement(storage, env, {
      sockets,
      database,
      userIndex,
      frontDoor,
      ownership,
      erasure,
      alarm
    }))
    this.admin = new HostAdmin(storage, env, {
      sockets,
      departures,
      liveness,
      database,
      connections,
      placement,
      frontDoor,
      ownership,
      erasure,
      alarm
    })
  }

  // ---------------- RPC: the legacy director's admin calls (the Worker verified the signed request) ----------------

  adminAssign(body: AssignBody, replay?: AdminReplayGuard | null) {
    return this.admin.assign(body, replay)
  }

  adminExport(replay?: AdminReplayGuard | null, userId?: string): Promise<ExportAnswer> {
    return this.admin.export(replay, userId)
  }

  adminErase(userId: string, replay?: AdminReplayGuard | null): Promise<EraseAnswer> {
    return this.admin.erase(userId, replay)
  }

  adminDrain(replay?: AdminReplayGuard | null): Promise<DrainAnswer> {
    return this.admin.drain(replay)
  }

  adminVerify(
    body: VerifyBody,
    replay?: AdminReplayGuard | null
  ): Promise<VerifyResult | ReplayRefusal> {
    return this.admin.verify(body, replay)
  }

  adminInspect(
    body: InspectBody,
    replay?: AdminReplayGuard | null
  ): Promise<InspectResult | ReplayRefusal> {
    return this.admin.inspect(body, replay)
  }

  // ---------------- RPC: the edge-native director endpoints (director.ts, front-door-director.ts) ----------------

  // POST /v1/assign: the Worker verified the relay JWT and that it names this host.
  directorAssign(ask: DirectorAsk): Promise<DirectorAssignAnswer> {
    return this.placement.assign(ask)
  }

  // POST /v1/resolve (kind 'resume') and the invite move (kind 'invite').
  directorVerify(body: VerifyBody, fallbackCellUrl: string): Promise<DirectorVerifyAnswer> {
    return this.placement.verify(body, fallbackCellUrl)
  }

  // POST /v1/assign through a front door.
  frontDoorConfirm(ask: { userId: string; relayHostId: string }): Promise<FrontDoorConfirm> {
    return this.placement.confirmAtFrontDoor(ask)
  }

  // POST /v1/resolve through a front door: as the director's resume check, unless the director is
  // taking the host away.
  frontDoorVerify(body: VerifyBody, fallbackCellUrl: string): Promise<FrontDoorVerifyAnswer> {
    return this.placement.verifyAtFrontDoor(body, fallbackCellUrl)
  }

  // Health probe (GET /__health/object, health.ts, on the canary object; region-probe.ts, on the
  // region probe objects): one read of the object's SQLite. No writes, no alarm, no storage created.
  healthCheck(): { ok: true } {
    this.ctx.storage.sql.exec('SELECT 1').one()
    return { ok: true }
  }

  // ---------------- RPC: phones ----------------

  // From the Worker: the slot of this host's splice pool a new phone connects through. The
  // connection budget is enforced in authorizePhone.
  // Object backend: null for a host the director has not pushed (never, or wiped since), so the
  // Worker answers the phone without this object or a splice object writing any storage.
  async allocateConnId(relayHostId: string): Promise<string | null> {
    if (edgeConfig(this.env).backend === 'object' && !this.database.pushed()) {
      return null
    }
    return this.slots.pick(relayHostId)
  }

  // From SpliceRelay: the phone presented relay-auth to its splice object.
  authorizePhone(
    connId: string,
    credentialToken: string,
    e2eeHello?: string
  ): Promise<AuthorizeResult> {
    return this.phones.authorize(connId, credentialToken, e2eeHello)
  }

  // From SpliceRelay: the host's data socket presented a valid ticket to the splice object.
  confirmSplice(
    connId: string,
    generation: number,
    e2eeHelloForwarded = false
  ): Promise<ConfirmResult> {
    return this.phones.confirm(connId, generation, e2eeHelloForwarded)
  }

  spliceClosed(connId: string): Promise<void> {
    return this.connections.ended(connId)
  }

  // ---------------- the control socket ----------------

  async fetch(request: Request): Promise<Response> {
    const kind = request.headers.get('x-edge-kind')
    if (kind === 'abort' && this.env.SPIKE_ADMIN === '1') {
      this.ctx.abort('spike reset')
    }
    if (kind === 'info' && this.env.SPIKE_DEBUG === '1') {
      const session = await this.session.read()
      return Response.json({
        version: this.env.EDGE_VERSION ?? 'dev',
        generation: session?.generation ?? null,
        controls: this.sockets.controls().length,
        conns: Object.keys(await this.connections.read()).length
      })
    }
    if (kind !== 'control') {
      return new Response(null, { status: 404 })
    }
    // A new control's hello decides rebind against the controls still listed.
    await this.liveness.closeSilent()
    const origin = request.headers.get('x-edge-origin') ?? ''
    const claims = JSON.parse(request.headers.get('x-edge-claims') ?? 'null') as EdgeClaims
    const pair = new WebSocketPair()
    const [client, server] = Object.values(pair) as [WebSocket, WebSocket]
    this.ctx.acceptWebSocket(server, ['control'])
    this.sockets.attach(server, {
      k: 'control',
      place: request.headers.get('x-edge-place') ?? undefined,
      phase: 'hello',
      claims,
      origin,
      caps: [...parseRelayHostCapabilities(request.headers.get('x-orca-host-capabilities') ?? '')],
      deadline: Date.now() + RELAY_PROTOCOL_LIMITS.firstFrameDeadlineMs,
      openedAt: Date.now()
    })
    await this.objectAlarm.reschedule()
    return new Response(null, { status: 101, webSocket: client })
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    const a = this.sockets.attachment(ws)
    if (!a) {
      return
    }
    return this.frames.receive(ws, a, message)
  }

  async webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> {
    await this.departures.record(ws, code, reason)
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    await this.departures.record(ws, 1006, '')
  }

  // ---------------- the alarm ----------------

  async alarm(): Promise<void> {
    const now = Date.now()
    for (const ws of this.sockets.all()) {
      const a = this.sockets.attachment(ws)
      if (!a) {
        continue
      }
      if (a.k === 'control' && a.phase === 'active') {
        const closed = this.liveness.check(ws, a, now)
        if (closed) {
          await this.departures.record(ws, closed.code, '', closed.goneAt)
        }
      } else if (now >= a.deadline) {
        this.handshake.closeOverdue(ws, a)
        await this.departures.record(ws, 1006, '')
      }
    }
    const session = await this.session.read()
    if (
      session?.orphanedAt != null &&
      !this.sockets.active() &&
      now - session.orphanedAt >= edgeConfig(this.env).orphanGraceMs
    ) {
      await this.connections.closeAllSplices(RELAY_CLOSE_CODE.PEER_DROPPED, 'host control lost')
      // Re-read: a control seated during the calls, or an erasure, has its own session (or none) now.
      const current = await this.session.read()
      if (current?.generation === session.generation && !this.sockets.active()) {
        await this.session.save({ ...current, orphanedAt: null })
      }
    }
    if (edgeConfig(this.env).backend === 'object') {
      const sweepAt = await this.sweepSchedule.read()
      if (sweepAt !== undefined && sweepAt <= now && (await this.erasure.sweep(now)) === 'wiped') {
        return
      }
    }
    await this.userIndex.flush(now)
    await this.objectAlarm.reschedule()
  }
}
