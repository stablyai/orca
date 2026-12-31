// A seated host's credential commands: same messages and error codes as the cells
// (ControlCommands in control-commands), through the shared credential store.
// Edge hosts write no activity leases; bases and token expiry cover erasure.
import {
  DeviceRevokeSchema,
  InviteCreateSchema
} from '../../../../packages/relay-contract/src/control-messages'
import {
  DeviceCredentialInstallSchema,
  DeviceCredentialInstallStatusSchema,
  DeviceResumeConfirmSchema
} from '../../../../packages/relay-contract/src/credential-messages'
import { RELAY_PROTOCOL_LIMITS } from '../../../../packages/relay-contract/src/protocol-limits'
import { controlErrorCode } from '../edge-backend'
import type { ControlAttachment } from './control-attachment'
import { authActive } from './control-authorization'
import type { ControlSockets } from './control-sockets'
import type { HostDatabase } from './host-database'

export class CredentialCommands {
  constructor(
    private readonly sockets: Pick<ControlSockets, 'send'>,
    private readonly database: Pick<HostDatabase, 'backend'>
  ) {}

  async run(
    ws: WebSocket,
    a: ControlAttachment,
    type: unknown,
    body: Record<string, unknown>
  ): Promise<void> {
    if (typeof type !== 'string') {
      return
    }
    const identity = { userId: a.claims.userId, relayHostId: a.claims.relayHostId }
    const generation = a.generation ?? 0
    try {
      if (type === 'invite-create') {
        if (!authActive(a)) {
          throw new Error('authorization_expired')
        }
        const request = InviteCreateSchema.parse(body)
        const invite = await this.database.backend.createInvite(identity, request.relayDeviceId)
        this.sockets.send(ws, { type: 'invite-created', reqId: request.reqId, ...invite })
        return
      }
      if (type === 'device-credential-install') {
        const request = DeviceCredentialInstallSchema.parse(body)
        if (!authActive(a) && request.authorization.mode === 'authenticated-direct') {
          throw new Error('authorization_expired')
        }
        if (request.authorization.mode === 'authenticated-direct') {
          await this.database.backend.recordDirectAuthorization({
            ...identity,
            relayDeviceId: request.relayDeviceId,
            directAuthId: request.authorization.directAuthId,
            owningControlGeneration: generation,
            deadline: Date.now() + RELAY_PROTOCOL_LIMITS.resumeConfirmationDeadlineMs
          })
        }
        const result = await this.database.backend.installCredential({
          ...identity,
          ...request,
          owningControlGeneration: generation
        })
        this.sockets.send(ws, { type: 'device-credential-installed', ...result })
        return
      }
      if (type === 'device-credential-install-status') {
        const request = DeviceCredentialInstallStatusSchema.parse(body)
        const result = await this.database.backend.installStatus({ ...identity, ...request })
        this.sockets.send(ws, {
          type: 'device-credential-install-status-result',
          v: 1,
          reqId: request.reqId,
          state: result ? 'committed' : 'not-found',
          ...(result ? { result } : {})
        })
        return
      }
      if (type === 'device-resume-confirm') {
        const request = DeviceResumeConfirmSchema.parse(body)
        const result = await this.database.backend.confirmResume({
          ...identity,
          ...request,
          owningControlGeneration: generation
        })
        this.sockets.send(ws, { type: 'device-resume-confirmed', ...result })
        return
      }
      if (type === 'device-revoke') {
        const request = DeviceRevokeSchema.parse(body)
        await this.database.backend.revoke(identity, request.relayDeviceId)
        this.sockets.send(ws, { type: 'device-revoked', reqId: request.reqId })
        return
      }
      this.sockets.send(ws, { type: 'control-error', code: 'unknown_control_message' })
    } catch (error) {
      const reqId = typeof body.reqId === 'string' ? body.reqId : undefined
      this.sockets.send(ws, {
        type: 'control-error',
        ...(reqId ? { reqId } : {}),
        code: controlErrorCode(error)
      })
    }
  }
}
