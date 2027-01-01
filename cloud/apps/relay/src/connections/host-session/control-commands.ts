import { RELAY_CLOSE_CODE } from '@orca-cloud/relay-contract/close-codes'
import {
  AuthRefreshSchema,
  DeviceRevokeSchema,
  InviteCreateSchema
} from '@orca-cloud/relay-contract/control-messages'
import {
  DeviceCredentialInstallSchema,
  DeviceCredentialInstallStatusSchema,
  DeviceResumeConfirmSchema
} from '@orca-cloud/relay-contract/credential-messages'
import { RELAY_PROTOCOL_LIMITS } from '@orca-cloud/relay-contract/protocol-limits'
import type WebSocket from 'ws'
import type { RawData } from 'ws'
import type { RelayTokenClaims } from '../../authentication/relay-token-verifier.js'
import { RelayStoreError } from '../../credentials/credential-store.js'
import { isRelayDatabaseTransientError } from '../../database/relay-database-transient-error.js'
import { describeRelayFailure, relayErrorSlug } from '../../observability/relay-error-redaction.js'
import { framePayload, sendFrame } from './control-frames.js'
import type { HostSeats } from './host-seats.js'
import { type HostSession, sameHostIdentity } from './host-session.js'
import type { HostSessionContext } from './host-session-context.js'
import type { IdleCutovers } from './idle-cutovers.js'
import type { PhoneConfirmations } from './phone-confirmations.js'

export type VerifyRelayToken = (token: string) => Promise<RelayTokenClaims | null>

// Intentional throws are store codes or slugs; anything else could carry the database URL.
function controlErrorCode(type: string, error: unknown): string {
  if (error instanceof RelayStoreError) {
    return error.code
  }
  const slug = relayErrorSlug(error)
  if (slug) {
    return slug
  }
  console.warn(`[orca-relay] control ${type} failed: ${describeRelayFailure(error)}`)
  return isRelayDatabaseTransientError(error) ? 'database_transient' : 'control_operation_failed'
}

function sendControlError(session: HostSession, reqId: string | undefined, code: string): void {
  if (session.socket) {
    sendFrame(session.socket, 'control-error', { ...(reqId ? { reqId } : {}), code })
  }
}

// What a host asks of its control: a fresh token, or a change to its phones' credentials.
export class ControlCommands {
  constructor(
    private readonly context: HostSessionContext,
    private readonly verifyRelayToken: VerifyRelayToken,
    private readonly idleCutovers: IdleCutovers,
    private readonly seats: HostSeats,
    private readonly confirmations: PhoneConfirmations
  ) {}

  async refreshToken(session: HostSession, socket: WebSocket, raw: RawData): Promise<void> {
    const release = this.idleCutovers.beginWork(session.relayHostId)
    if (!release) {
      socket.close(RELAY_CLOSE_CODE.DRAINING, 'resolve-director')
      return
    }
    try {
      await this.refreshTokenUnfenced(session, socket, raw)
    } finally {
      release()
    }
  }

  async run(session: HostSession, type: unknown, raw: RawData): Promise<void> {
    const release = this.idleCutovers.beginWork(session.relayHostId)
    if (!release) {
      session.socket?.close(RELAY_CLOSE_CODE.DRAINING, 'resolve-director')
      return
    }
    try {
      await this.runUnfenced(session, type, raw)
    } finally {
      release()
    }
  }

  private async refreshTokenUnfenced(
    session: HostSession,
    socket: WebSocket,
    raw: RawData
  ): Promise<void> {
    const parsed = AuthRefreshSchema.safeParse(framePayload(raw, 'auth-refresh'))
    if (!parsed.success) {
      return
    }
    const refreshed = await this.verifyRelayToken(parsed.data.relayJwt)
    if (!refreshed || !sameHostIdentity(session.identity, refreshed)) {
      socket.close(RELAY_CLOSE_CODE.BAD_OUTER_CREDENTIAL, 'refresh identity changed')
      return
    }
    session.adoptLaterExpiry(refreshed)
    if (!session.regionalDrain.attemptId) {
      this.seats.markActive(session)
    }
  }

  private async runUnfenced(session: HostSession, type: unknown, raw: RawData): Promise<void> {
    if (typeof type !== 'string' || !session.socket) {
      return
    }
    const { config, store, assignments, now } = this.context
    try {
      const identity = session.storeIdentity
      if (type === 'invite-create') {
        if (session.state !== 'active') {
          throw new Error('authorization_expired')
        }
        const request = InviteCreateSchema.parse(framePayload(raw, type))
        const activityId = `invite-offer:${request.reqId}`
        if (config.role === 'cell') {
          await assignments.acquireActivity(identity, {
            activityId,
            kind: 'invite',
            cellId: config.cellId
          })
        }
        let invite
        try {
          invite = await store.createInvite(identity, request.relayDeviceId)
          if (config.role === 'cell') {
            await assignments.acquireActivity(identity, {
              activityId,
              kind: 'invite',
              cellId: config.cellId,
              expiresAt: invite.expiresAt
            })
          }
        } catch (error) {
          if (config.role === 'cell') {
            await assignments.releaseActivity(identity, activityId)
          }
          throw error
        }
        sendFrame(session.socket, 'invite-created', { reqId: request.reqId, ...invite })
        return
      }
      if (type === 'device-credential-install') {
        const request = DeviceCredentialInstallSchema.parse(framePayload(raw, type))
        if (session.state !== 'active' && request.authorization.mode === 'authenticated-direct') {
          throw new Error('authorization_expired')
        }
        const installActivityId = `install:${request.reqId}`
        if (config.role === 'cell') {
          await assignments.acquireActivity(identity, {
            activityId: installActivityId,
            kind: 'install',
            cellId: config.cellId
          })
        }
        let result
        try {
          if (request.authorization.mode === 'authenticated-direct') {
            await store.recordDirectAuthorization({
              ...identity,
              relayDeviceId: request.relayDeviceId,
              directAuthId: request.authorization.directAuthId,
              owningControlGeneration: session.generation,
              deadline: now() + RELAY_PROTOCOL_LIMITS.resumeConfirmationDeadlineMs
            })
          }
          result = await store.installCredential({
            ...identity,
            ...request,
            owningControlGeneration: session.generation
          })
        } finally {
          if (config.role === 'cell') {
            await assignments.releaseActivity(identity, installActivityId)
          }
        }
        if (request.authorization.mode === 'relay-basis') {
          await assignments.releaseActivity(identity, `invite:${request.authorization.basisConnId}`)
        }
        sendFrame(session.socket, 'device-credential-installed', result)
        return
      }
      if (type === 'device-credential-install-status') {
        const request = DeviceCredentialInstallStatusSchema.parse(framePayload(raw, type))
        const result = await store.installStatus({ ...identity, ...request })
        sendFrame(session.socket, 'device-credential-install-status-result', {
          v: 1,
          reqId: request.reqId,
          state: result ? 'committed' : 'not-found',
          ...(result ? { result } : {})
        })
        return
      }
      if (type === 'device-resume-confirm') {
        const request = DeviceResumeConfirmSchema.parse(framePayload(raw, type))
        const confirm = { ...identity, ...request, owningControlGeneration: session.generation }
        const phonePath = this.confirmations.pathOf(confirm)
        let result
        try {
          result =
            phonePath === 'memory'
              ? await this.confirmations.confirmInMemory(confirm)
              : await store.confirmResume(confirm)
        } catch (error) {
          this.confirmations.recordFailure(error, phonePath)
          throw error
        }
        // After a committed confirm: a failed release is not a failed confirm.
        if (phonePath === 'db') {
          await assignments.releaseActivity(identity, `confirmation:${request.basisConnId}`)
        }
        sendFrame(session.socket, 'device-resume-confirmed', result)
        return
      }
      if (type === 'device-revoke') {
        const request = DeviceRevokeSchema.parse(framePayload(raw, type))
        await store.revoke(identity, request.relayDeviceId)
        sendFrame(session.socket, 'device-revoked', { reqId: request.reqId })
        return
      }
      sendControlError(session, undefined, 'unknown_control_message')
    } catch (error) {
      const candidate = framePayload(raw, type)
      const reqId =
        typeof candidate === 'object' && candidate && 'reqId' in candidate
          ? String(candidate.reqId)
          : undefined
      sendControlError(session, reqId, controlErrorCode(type, error))
    }
  }
}
