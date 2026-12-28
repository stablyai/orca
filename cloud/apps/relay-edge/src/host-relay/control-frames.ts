// Frames a host sends on its control socket: handshake steps, pongs, keepalives, token refreshes
// and credential commands.
import { RELAY_CLOSE_CODE } from '../../../../packages/relay-contract/src/close-codes'
import {
  AuthRefreshSchema,
  RELAY_CLIENT_KEEPALIVE_ACK_FRAME
} from '../../../../packages/relay-contract/src/control-messages'
import { CONTROL_MAX_FRAME_BYTES, MESSAGE_TOO_BIG, frameOver } from '../bytes'
import type { Env } from '../env'
import { verifyRelayJwt } from '../jwt'
import { metric } from '../metrics'
import type { ControlAttachment } from './control-attachment'
import { acceptRefresh, authHold, rejectRefresh, sameIdentity } from './control-authorization'
import type { ControlHandshake } from './control-handshake'
import type { ControlSockets } from './control-sockets'
import type { CredentialCommands } from './credential-commands'
import type { ObjectAlarm } from './object-alarm'

type FrameNeeds = {
  sockets: Pick<ControlSockets, 'attachment' | 'attach' | 'close' | 'keepalive'>
  handshake: Pick<ControlHandshake, 'onHello' | 'onProof'>
  commands: Pick<CredentialCommands, 'run'>
  alarm: Pick<ObjectAlarm, 'reschedule'>
}

export class ControlFrames {
  constructor(
    private readonly env: Env,
    private readonly needs: FrameNeeds
  ) {}

  async receive(ws: WebSocket, a: ControlAttachment, message: string | ArrayBuffer): Promise<void> {
    const { sockets, handshake, commands } = this.needs
    if (frameOver(message, CONTROL_MAX_FRAME_BYTES)) {
      sockets.close(ws, MESSAGE_TOO_BIG, 'frame too large')
      return
    }
    const now = Date.now()
    // Liveness is any inbound frame from an active control, not only pongs: a host busy sending
    // commands or refreshes is alive even when its pongs are late. `lastPongAt` keeps its name so
    // attachments of controls hibernating across a deploy read the same field.
    if (a.phase === 'active') {
      a.lastPongAt = now
      sockets.attach(ws, a)
    }
    if (typeof message !== 'string') {
      if (a.phase !== 'active') {
        sockets.close(ws, RELAY_CLOSE_CODE.BAD_OUTER_CREDENTIAL, 'binary hello')
      }
      return
    }
    let parsed: Record<string, unknown>
    try {
      parsed = JSON.parse(message) as Record<string, unknown>
    } catch {
      sockets.close(ws, RELAY_CLOSE_CODE.BAD_OUTER_CREDENTIAL, 'invalid control JSON')
      return
    }
    const { type, ...body } = parsed
    if (a.phase === 'hello') {
      return handshake.onHello(ws, a, type, body)
    }
    // The client waits for the challenge; nothing else is valid until then.
    if (a.phase === 'checking') {
      return
    }
    if (a.phase === 'proof') {
      return handshake.onProof(ws, a, type, body)
    }
    if (type === 'pong') {
      if (typeof body.t === 'number') {
        metric(this.env, 'pong_rtt_ms', now - body.t, '', [], '', a.place)
      }
      return
    }
    // Normally answered by the runtime (host-relay.ts); a frame that differs only in spacing
    // still gets its answer here.
    if (type === 'keepalive') {
      ws.send(RELAY_CLIENT_KEEPALIVE_ACK_FRAME)
      return
    }
    if (type === 'auth-refresh') {
      return this.refreshAuthorization(ws, body)
    }
    return commands.run(ws, a, type, body)
  }

  private async refreshAuthorization(ws: WebSocket, body: Record<string, unknown>): Promise<void> {
    const { sockets, alarm } = this.needs
    const parsed = AuthRefreshSchema.safeParse(body)
    if (!parsed.success) {
      metric(this.env, 'auth_refresh', 1, 'invalid', [], '', sockets.attachment(ws)?.place)
      return
    }
    const verified = await verifyRelayJwt(this.env, parsed.data.relayJwt)
    // Re-read after the await: the attachment may have moved on (pongs, pings) meanwhile.
    const current = sockets.attachment(ws)
    if (!current || current.k !== 'control') {
      return
    }
    // Keys unavailable (cold isolate, auth unreachable) says nothing about the token: keep the
    // socket and its current claims unchanged; the next refresh retries. The mark lets the alarm
    // hold it past exp + grace, bounded (KEYS_UNAVAILABLE_AUTH_GRACE_MS), instead of closing a
    // valid desktop 4401 for an outage; phones still see the authorization as expired at exp.
    if (!verified.ok && verified.reason === 'keys_unavailable') {
      metric(this.env, 'auth_refresh', 1, 'keys_unavailable', [], '', current.place)
      current.keysUnavailableAt = Date.now()
      sockets.attach(ws, current)
      return
    }
    const claims = verified.ok ? verified.claims : null
    if (!claims || !sameIdentity(claims, current.claims)) {
      metric(
        this.env,
        'auth_refresh',
        1,
        claims ? 'identity_changed' : 'invalid',
        [],
        '',
        current.place
      )
      rejectRefresh(current)
      sockets.attach(ws, current)
      sockets.close(ws, RELAY_CLOSE_CODE.BAD_OUTER_CREDENTIAL, 'refresh identity changed')
      return
    }
    const extended = claims.exp > current.claims.exp
    // A judged refresh ends any keys-outage hold: an unextended token expires as it would have.
    if (authHold(current)) {
      metric(
        this.env,
        'auth_expired_held',
        Math.round((Date.now() - current.claims.exp) / 1000),
        extended ? 'rescued' : 'ended',
        [],
        sockets.keepalive(current) ? 'keepalive' : 'legacy',
        current.place
      )
    }
    acceptRefresh(current, claims, extended)
    metric(this.env, 'auth_refresh', 1, extended ? 'extended' : 'unchanged', [], '', current.place)
    sockets.attach(ws, current)
    await alarm.reschedule()
  }
}
