import type { DaemonClient } from '../../transport/client/daemon-client'
import type {
  DaemonPtyAdapterOptions,
  DaemonIdleRetirementResult
} from './daemon-pty-adapter-options'
import type { DaemonPtyClosure } from './daemon-pty-closure'
import type { DaemonPtyIdentityAudit } from './daemon-pty-identity-audit'
import { CLEAN_DISCONNECT_PROTOCOL_VERSION } from '../../protocol/daemon-protocol-version'
import { requestClientIdleRetirement } from '../routing/daemon-legacy-idle-retirement'
import { settleRetiredProviderRelayStart } from '../../../provider-relay/provider-relay-ownership'

type IdleRetirementParts = {
  client: DaemonClient
  closure: Pick<DaemonPtyClosure, 'adoptionClosed' | 'permanentlyClosed'>
  audit: Pick<DaemonPtyIdentityAudit, 'getLastAuthenticatedDaemonIdentity'>
  isDisconnecting: () => boolean
  onAccepted: DaemonPtyAdapterOptions['onIdleRetirementAccepted']
}

/** Asks an empty daemon to exit, admitting no new session until it refuses. */
export class DaemonPtyIdleRetirement {
  private idleRetirementAdmissionClosed = false
  private idleRetirementState: 'open' | 'checking' | 'retiring' | 'unverifiable' = 'open'
  private retiredInstance: string | undefined
  private releaseRetiredFenceOnSuccessor = false
  private idleRetirement: {
    expectedInstance: string | undefined
    canDispatch: (() => boolean) | undefined
    request: Promise<DaemonIdleRetirementResult>
  } | null = null

  constructor(private readonly parts: IdleRetirementParts) {}

  async requestIdleRetirement(
    expectedInstance?: string,
    canDispatch?: () => boolean
  ): Promise<DaemonIdleRetirementResult> {
    const instance = this.parts.client.getDaemonIdentity()?.launchNonce
    if (
      (expectedInstance !== undefined && instance !== expectedInstance) ||
      canDispatch?.() === false
    ) {
      return { state: 'unverifiable' }
    }
    if (this.parts.client.protocolVersion < CLEAN_DISCONNECT_PROTOCOL_VERSION) {
      return { state: 'unsupported' }
    }
    if (this.idleRetirementState === 'retiring') {
      return this.hasRetiredForIdle() ? { state: 'retiring' } : { state: 'unverifiable' }
    }
    const pending = this.idleRetirement
    if (pending) {
      if (expectedInstance !== pending.expectedInstance || canDispatch !== pending.canDispatch) {
        return { state: 'unverifiable' }
      }
      const result = await pending.request
      return result.state === 'retiring' && (!this.hasRetiredForIdle() || canDispatch?.() === false)
        ? { state: 'unverifiable' }
        : result
    }
    if (
      this.parts.isDisconnecting() ||
      (this.parts.closure.adoptionClosed && this.idleRetirementState === 'open')
    ) {
      return { state: 'unverifiable' }
    }
    this.idleRetirementAdmissionClosed = this.parts.closure.adoptionClosed = true
    this.idleRetirementState = 'checking'
    const request = this.finishIdleRetirementRequest(expectedInstance, canDispatch).finally(() => {
      if (this.idleRetirement?.request === request) {
        this.idleRetirement = null
      }
    })
    return (this.idleRetirement = { expectedInstance, canDispatch, request }).request
  }

  private async finishIdleRetirementRequest(
    expectedInstance: string | undefined,
    canDispatch?: () => boolean
  ): Promise<DaemonIdleRetirementResult> {
    try {
      await this.parts.client.ensureConnected()
    } catch {
      // No retirement RPC was sent; reopen this adapter's admission.
      this.reopenAfterRefusedIdleRetirement()
      return { state: 'unverifiable' }
    }
    const liveIdentity = this.parts.client.getDaemonIdentity()
    const instance = liveIdentity?.launchNonce
    if (
      !liveIdentity ||
      (expectedInstance !== undefined && instance !== expectedInstance) ||
      (canDispatch && !canDispatch())
    ) {
      this.reopenAfterRefusedIdleRetirement()
      return { state: 'unverifiable' }
    }
    const result = await requestClientIdleRetirement(this.parts.client)
    if (result.state === 'retiring') {
      this.parts.onAccepted?.(liveIdentity)
      this.retiredInstance = instance
      if (instance) {
        settleRetiredProviderRelayStart(instance)
      }
      this.idleRetirementState = 'retiring'
      return this.hasRetiredForIdle() ? { state: 'retiring' } : { state: 'unverifiable' }
    }
    if (result.state === 'busy') {
      return this.reopenAfterRefusedIdleRetirement()
        ? { ...result, admissionReopened: true }
        : result
    }
    // The daemon may have accepted before contact was lost; keep admission and respawn fenced.
    this.idleRetirementState = 'unverifiable'
    return result
  }

  isIdleRetirementAdmissionClosed = (): boolean => this.idleRetirementAdmissionClosed
  hasRetiredForIdle(): boolean {
    if (this.idleRetirementState !== 'retiring') {
      return false
    }
    const latest =
      this.parts.client.getDaemonIdentity() ??
      this.parts.client.getLastHelloDaemonIdentity() ??
      this.parts.audit.getLastAuthenticatedDaemonIdentity()
    return latest === null || latest.launchNonce === this.retiredInstance
  }

  /** Reopens admission an idle-retirement attempt fenced without retiring the daemon. */
  releaseIdleRetirementFence(): void {
    if (this.idleRetirementState === 'retiring') {
      this.releaseRetiredFenceOnSuccessor = true
      this.reconcileRetiredAdmission()
    } else if (this.idleRetirementState !== 'unverifiable' && !this.idleRetirement) {
      this.reopenAfterRefusedIdleRetirement()
    }
  }

  reconcileRetiredAdmission(): void {
    const launchNonce = this.parts.client.getDaemonIdentity()?.launchNonce
    if (
      !this.releaseRetiredFenceOnSuccessor ||
      this.retiredInstance === undefined ||
      this.parts.isDisconnecting() ||
      launchNonce === undefined ||
      launchNonce === this.retiredInstance
    ) {
      return
    }
    this.reopenAfterRefusedIdleRetirement()
  }

  private reopenAfterRefusedIdleRetirement(): boolean {
    if (this.parts.closure.permanentlyClosed) {
      return false
    }
    this.idleRetirementState = 'open'
    this.retiredInstance = undefined
    this.releaseRetiredFenceOnSuccessor =
      this.idleRetirementAdmissionClosed =
      this.parts.closure.adoptionClosed =
        false
    return true
  }
}
