import type { DeveloperPermissionStatus } from '../../../../shared/app-lifecycle/permissions/developer-permissions-types'
import type {
  DaemonAsyncIoHealth,
  DaemonAsyncIoStatus
} from '../../../../shared/terminal/daemon/daemon-async-io-health'
import type {
  AutomaticWorkResumeOutcome,
  AutomaticWorkResumeResult,
  AutomaticWorkStatus,
  AutomaticWorkStatusOutcome
} from '../../../../shared/terminal/pty/admission/spawn-admission-contract'
import type {
  TerminalLimitStatus,
  TerminalLimitUpdate
} from '../../../../shared/terminal/runtime-policy/terminal-limit-policy'
import { requestAutomaticWork } from '../../admission/daemon-automatic-work-protocol'
import { isUnknownRequestTypeError } from '../../endpoint/identity/daemon-endpoint-errors'
import { sameEndpointIdentity } from '../../endpoint/identity/daemon-endpoint-incarnation'
import { observeDaemonAsyncIoHealth } from '../../observability/daemon-async-io-telemetry-event'
import type { DaemonClient } from '../../transport/client/daemon-client'

type HostQueriesParts = {
  client: DaemonClient
  ensureConnected: () => Promise<void>
}

/** Asks about the daemon itself rather than one of its terminals. */
export class DaemonPtyHostQueries {
  constructor(private readonly parts: HostQueriesParts) {}

  async terminalLimit(update?: TerminalLimitUpdate): Promise<TerminalLimitStatus | null> {
    await this.parts.ensureConnected()
    const identity = this.parts.client.getDaemonIdentity()
    if (update && identity?.launchNonce !== update.daemonNonce) {
      throw new Error('Terminal host changed. Refresh the setting and try again.')
    }
    try {
      const type = update ? 'setTerminalLimit' : 'terminalLimitStatus'
      const status = await this.parts.client.request<TerminalLimitStatus>(type, update)
      if (
        !identity ||
        this.parts.client.getDaemonIdentity()?.launchNonce !== identity.launchNonce ||
        status.daemonNonce !== identity.launchNonce
      ) {
        throw new Error('Terminal host changed. Refresh the setting and try again.')
      }
      return status
    } catch (error) {
      if (isUnknownRequestTypeError(error)) {
        return null
      }
      throw error
    }
  }

  async getAsyncIoHealth(): Promise<DaemonAsyncIoStatus> {
    if (!this.parts.client.isConnected()) {
      return { state: 'unverifiable' }
    }
    const identity = this.parts.client.getDaemonIdentity()
    try {
      const health = await this.parts.client.request<unknown>('asyncIoHealth', undefined, 7_000)
      if (
        health &&
        typeof health === 'object' &&
        'state' in health &&
        (health.state === 'healthy' || health.state === 'stalled') &&
        'pendingMs' in health &&
        typeof health.pendingMs === 'number' &&
        Number.isFinite(health.pendingMs) &&
        health.pendingMs >= 0
      ) {
        const result: DaemonAsyncIoHealth = { state: health.state, pendingMs: health.pendingMs }
        // A reply that crossed a reconnect cannot be attributed to either incarnation.
        const current = this.parts.client.getDaemonIdentity()
        if (identity && current && sameEndpointIdentity(identity, current)) {
          observeDaemonAsyncIoHealth(identity, this.parts.client.protocolVersion, result)
        }
        return result
      }
    } catch (error) {
      if (isUnknownRequestTypeError(error)) {
        return { state: 'unsupported' }
      }
    }
    return { state: 'unverifiable' }
  }

  async getFullDiskAccessStatus(): Promise<DeveloperPermissionStatus> {
    if (!this.parts.client.isConnected()) {
      return 'unknown'
    }
    try {
      const result = await this.parts.client.request<unknown>(
        'fullDiskAccessStatus',
        undefined,
        3000
      )
      if (result && typeof result === 'object' && 'status' in result) {
        const { status } = result
        if (status === 'granted' || status === 'denied' || status === 'unsupported') {
          return status
        }
      }
    } catch {
      // Older daemons and lost host contact cannot establish a permission verdict.
    }
    return 'unknown'
  }

  async assertRestartHealth(launchNonce: string): Promise<void> {
    const health = await this.parts.client.request<{ healthy: true }>(
      'ptySpawnHealth',
      undefined,
      3_000
    )
    if (
      health?.healthy !== true ||
      this.parts.client.getDaemonIdentity()?.launchNonce !== launchNonce
    ) {
      throw new Error('Could not verify the restarted terminal daemon')
    }
  }

  async getAutomaticWorkStatus(): Promise<AutomaticWorkStatusOutcome> {
    await this.parts.ensureConnected()
    return requestAutomaticWork<AutomaticWorkStatus>(this.parts.client, 'automaticWorkStatus')
  }

  async resumeAutomaticWork(daemonNonce: string): Promise<AutomaticWorkResumeOutcome> {
    await this.parts.ensureConnected()
    return requestAutomaticWork<AutomaticWorkResumeResult>(
      this.parts.client,
      'resumeAutomaticWork',
      daemonNonce
    )
  }
}
