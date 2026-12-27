import {
  ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY,
  ORCHESTRATION_CONTRACT_VERSION,
  ORCHESTRATION_BEST_EFFORT_SEND_INTERRUPT_RUNTIME_CAPABILITY,
  ORCHESTRATION_WORKER_SETUP_TIMEOUT_RUNTIME_CAPABILITY
} from '../../../../shared/orchestration/orchestration-runtime-capabilities'
import { asPlainRecord } from '#shared/validation/plain-record'
import { sendResult, sendOnVerifiedFederationRuntime } from './federation-send-interrupt-capability'
import type { RuntimeOrchestrationEnvelope } from '../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import {
  isOrchestrationMutation,
  orchestrationMigrationData
} from '../../../../shared/orchestration/orchestration-rpc-contract'
import type { RuntimeStatus } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type {
  OrchestrationEnvironmentCallOptions,
  OrchestrationEnvironmentTransport,
  OrchestrationWorkerServer
} from './environment-transport'
import { OrchestrationError } from '../orchestration-error'
import { UnsentRequestError } from './unsent-request-error'
import {
  clearFederationAckCheckpoints,
  releaseFederationAckCheckpoint
} from '../legacy-remote-home/federation-ack-checkpoints'
import type { FederatedSyncResult } from '../legacy-remote-home/federation-sync'
import { FederationAcknowledgmentRecovery } from '../legacy-remote-home/federation-acknowledgment-recovery'
import type { OrchestrationDb } from '../db/orchestration-db'
import { FederationWorkFence } from './federation-work-fence'
import type { FederationRuntime } from './federation-runtime'
import {
  FederationRelayScheduler,
  type FederationRelayTickOutcome
} from './relay/federation-relay-scheduler'

export class RuntimeOrchestrationFederation {
  private readonly relays = new FederationRelayScheduler((dispatchId) => this.relayTick(dispatchId))
  private readonly acknowledgmentRecovery = new FederationAcknowledgmentRecovery({
    findNextAfter: (afterRowId) =>
      this.runtime
        .getOrchestrationDb()
        .federatedDispatches.findNextTerminalFederatedDispatchPendingAcknowledgment(afterRowId),
    sync: (dispatchId) => this.runtime.syncOrchestrationFederatedDispatch(dispatchId),
    acknowledgedThrough: (dispatchId) =>
      this.runtime.getOrchestrationDb().federatedDispatches.getFederatedDispatch(dispatchId)
        ?.to_home_acknowledged_sequence ?? null
  })
  private readonly syncs = new Map<
    string,
    { db: OrchestrationDb; promise: Promise<FederatedSyncResult> }
  >()
  private readonly warnings = new Set<string>()
  private readonly fence = new FederationWorkFence(() => this.runtime.getOrchestrationDb())
  private stopVerifiedWatch: (() => void) | null = null
  private stopRemovedWatch: (() => void) | null = null
  /** Worker server -> runtime incarnation that last proved the orchestration contract. */
  private readonly contractVerifiedRuntimeIds = new Map<string, string>()
  private readonly verifiedInterruptSupport = new Map<string, boolean>()

  constructor(
    private readonly runtime: FederationRuntime,
    private readonly transport: OrchestrationEnvironmentTransport | null
  ) {}

  resetForDatabaseChange(): void {
    this.resetRelayState()
  }

  async resolveWorkerServer(selector: string): Promise<OrchestrationWorkerServer> {
    if (!this.transport) {
      throw new OrchestrationError(
        'server_required',
        'Connected-server orchestration is unavailable in this runtime.'
      )
    }
    return await this.transport.resolve(selector)
  }

  async listWorkerServers(): Promise<readonly { environmentId: string; name: string }[]> {
    return (await this.transport?.list?.()) ?? []
  }

  async callWorkerServer(
    selector: string,
    method: string,
    params: unknown,
    timeoutMs?: number,
    envelope?: RuntimeOrchestrationEnvelope,
    internal?: OrchestrationEnvironmentCallOptions
  ): Promise<unknown> {
    const transport = this.transport
    if (!transport) {
      throw new OrchestrationError(
        'server_required',
        'Connected-server orchestration is unavailable in this runtime.'
      )
    }
    const { expectedEnvironmentPairingRevision, contractVerified, ...sendOptions } = internal ?? {}
    const send = (expectedRuntimeId?: string, selectedParams: unknown = params) =>
      transport.call(
        selector,
        method,
        selectedParams,
        timeoutMs,
        method.startsWith('orchestration.')
          ? { ...envelope, orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION }
          : envelope,
        expectedEnvironmentPairingRevision,
        { ...sendOptions, expectedRuntimeId }
      )
    const verify = () => this.verifyWorkerServerContract(transport, selector, timeoutMs, internal)
    if (
      method === 'orchestration.workerStart' &&
      asPlainRecord(params)?.setupTimeoutMs !== undefined
    ) {
      // A replacement runtime can satisfy the base contract but silently drop the setup deadline.
      const { runtimeId, status } = await verify()
      if (
        !runtimeId ||
        status.runtimeId !== runtimeId ||
        !status.capabilities?.includes(ORCHESTRATION_WORKER_SETUP_TIMEOUT_RUNTIME_CAPABILITY)
      ) {
        throw new UnsentRequestError(
          'capability_unsupported',
          'The worker server could not confirm support for --setup-timeout-ms. No worker was started.',
          { effectsApplied: false }
        )
      }
      const response = await send(runtimeId)
      if (!response.ok && response.error.code === 'runtime_environment_changed') {
        throw new UnsentRequestError(response.error.code, response.error.message, {
          effectsApplied: false
        })
      }
      return sendResult(response)
    }
    const response =
      isOrchestrationMutation(method, params) && !contractVerified
        ? await sendOnVerifiedFederationRuntime({
            selector,
            method,
            params,
            verifiedRuntimeIds: this.contractVerifiedRuntimeIds,
            verifiedInterruptSupport: this.verifiedInterruptSupport,
            send,
            verify
          })
        : await send()
    return sendResult(response)
  }

  /** Proves the current orchestration contract and returns the incarnation that proved it. */
  private async verifyWorkerServerContract(
    transport: OrchestrationEnvironmentTransport,
    selector: string,
    timeoutMs: number | undefined,
    internal: OrchestrationEnvironmentCallOptions | undefined
  ): Promise<{ runtimeId: string; supportsSendInterrupt: boolean; status: RuntimeStatus }> {
    this.stopRemovedWatch ??=
      transport.onEnvironmentRemoved?.((id) => this.forgetEnvironment(id)) ?? null
    const isCurrent = this.fence.forAnyServer()
    const statusResponse = await transport.call(
      selector,
      'status.get',
      undefined,
      timeoutMs,
      undefined,
      internal?.expectedEnvironmentPairingRevision
    )
    if (statusResponse.ok === false) {
      throw new UnsentRequestError(
        statusResponse.error.code,
        statusResponse.error.message,
        statusResponse.error.data
      )
    }
    const status = statusResponse.result as RuntimeStatus
    if (!status.capabilities?.includes(ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY)) {
      throw new OrchestrationError(
        'orchestration_migration_required',
        'The connected worker server does not support the current orchestration contract. No effects were applied.',
        orchestrationMigrationData('runtime_capability_missing')
      )
    }
    const runtimeId = statusResponse._meta.runtimeId
    const supportsSendInterrupt =
      status.capabilities?.includes(ORCHESTRATION_BEST_EFFORT_SEND_INTERRUPT_RUNTIME_CAPABILITY) ===
      true
    if (isCurrent()) {
      this.contractVerifiedRuntimeIds.set(selector, runtimeId)
      this.verifiedInterruptSupport.set(selector, supportsSendInterrupt)
    }
    return { runtimeId, supportsSendInterrupt, status }
  }

  syncDispatch(dispatchId: string): Promise<FederatedSyncResult> {
    const db = this.runtime.getOrchestrationDb()
    const current = this.syncs.get(dispatchId)
    if (current?.db === db) {
      return current.promise
    }
    const isCurrent = this.fence.forDispatch(db, dispatchId)
    const sync = import('../legacy-remote-home/federation-sync')
      .then(({ syncFederatedDispatch, federatedSyncMovedMail }) =>
        syncFederatedDispatch(this.runtime, dispatchId, isCurrent).then((result) => ({
          result,
          movedMail: federatedSyncMovedMail(result)
        }))
      )
      .then(({ result, movedMail }) => {
        if (this.syncs.get(dispatchId)?.promise === sync) {
          this.warnings.delete(dispatchId)
          this.relays.noteSynced(dispatchId, movedMail)
        }
        return result
      })
      .catch((error: unknown) => {
        if (this.syncs.get(dispatchId)?.promise === sync && !this.warnings.has(dispatchId)) {
          console.warn(`[orchestration] Federation sync failed for ${dispatchId}:`, error)
          this.warnings.add(dispatchId)
        }
        throw error
      })
      .finally(() => {
        if (this.syncs.get(dispatchId)?.promise !== sync) {
          return
        }
        this.syncs.delete(dispatchId)
        if (!db.federatedDispatches.isFederatedDispatchRelayEligible(dispatchId)) {
          releaseFederationAckCheckpoint(this.runtime, dispatchId)
        }
      })
    this.syncs.set(dispatchId, { db, promise: sync })
    return sync
  }

  async syncDispatchAfterCurrent(dispatchId: string): Promise<void> {
    const db = this.runtime.getOrchestrationDb()
    const isCurrent = this.fence.forDispatch(db, dispatchId)
    const current = this.syncs.get(dispatchId)
    if (current?.db === db) {
      await current.promise.catch(() => undefined)
    }
    if (!isCurrent()) {
      return
    }
    await this.syncDispatch(dispatchId)
  }

  /** keepAwake: a coordinator still waiting re-arms; it holds the base cadence without forcing a sync or cutting a failure backoff. */
  ensureRelay(runId?: string, options?: { keepAwake?: boolean }): void {
    if (!this.transport) {
      return
    }
    this.stopVerifiedWatch ??=
      this.transport.onEnvironmentVerified?.((environmentId) =>
        this.relays.resetEnvironment(environmentId)
      ) ?? null
    for (const dispatch of this.runtime
      .getOrchestrationDb()
      .federatedDispatches.listActiveFederatedDispatches(runId)) {
      if (options?.keepAwake) {
        this.relays.keepAwake(dispatch.dispatch_id, dispatch.environment_id)
      } else {
        this.relays.arm(dispatch.dispatch_id, dispatch.environment_id)
      }
    }
    this.acknowledgmentRecovery.ensure()
  }

  private async relayTick(dispatchId: string): Promise<FederationRelayTickOutcome> {
    if (
      !this.runtime
        .getOrchestrationDb()
        .federatedDispatches.isFederatedDispatchRelayEligible(dispatchId)
    ) {
      this.warnings.delete(dispatchId)
      return 'ended'
    }
    return this.syncDispatch(dispatchId).then(
      async (result): Promise<FederationRelayTickOutcome> => {
        const { federatedSyncMovedMail } = await import('../legacy-remote-home/federation-sync')
        return federatedSyncMovedMail(result) ? 'moved' : 'idle'
      },
      async (): Promise<FederationRelayTickOutcome> => {
        if (!(await this.isEnvironmentRemoved(dispatchId))) {
          return 'failed'
        }
        this.warnings.delete(dispatchId)
        return 'ended'
      }
    )
  }

  /** Checked only after a failed sync; a store read error keeps the relay retrying. */
  private async isEnvironmentRemoved(dispatchId: string): Promise<boolean> {
    const environmentId = this.runtime
      .getOrchestrationDb()
      .federatedDispatches.getFederatedDispatch(dispatchId)?.environment_id
    if (environmentId === undefined) {
      return false
    }
    try {
      // A removed server cannot answer; the next ensureRelay re-arms it if the server is added back.
      const removed = (await this.transport?.hasEnvironment?.(environmentId)) === false
      if (removed) {
        this.contractVerifiedRuntimeIds.delete(environmentId)
        this.verifiedInterruptSupport.delete(environmentId)
      }
      return removed
    } catch {
      return false
    }
  }

  private forgetEnvironment(environmentId: string): void {
    this.fence.removeServer(environmentId)
    this.contractVerifiedRuntimeIds.delete(environmentId)
    this.verifiedInterruptSupport.delete(environmentId)
  }

  private resetRelayState(): void {
    this.fence.reset()
    this.stopVerifiedWatch?.()
    this.stopVerifiedWatch = null
    this.stopRemovedWatch?.()
    this.stopRemovedWatch = null
    this.relays.clear()
    this.acknowledgmentRecovery.reset()
    this.warnings.clear()
    this.syncs.clear()
    this.contractVerifiedRuntimeIds.clear()
    this.verifiedInterruptSupport.clear()
    clearFederationAckCheckpoints(this.runtime)
  }

  stopRelay(): void {
    this.resetRelayState()
  }
}
