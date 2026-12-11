import { reenterPackagedElectron } from './app-launch/packaged-cli-interpreter'
import { randomUUID } from 'node:crypto'
import type {
  CliStatusResult,
  RuntimeStatus
} from '../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { runtimeHostConnectionState } from '../../shared/remote-runtime/host-status/runtime-host-connection-state'
import {
  isDurableMutation,
  isOrchestrationMutation,
  isTerminalPromptMutation,
  orchestrationMigrationData
} from '../../shared/orchestration/orchestration-rpc-contract'
import type { PairedRuntimeConnection } from '../../shared/remote-runtime/pairing/paired-runtime-connection'
import { getDefaultUserDataPath } from './profile/metadata'
import { getCliStatus, getOfflineRuntimeAdmission } from './status/status'
import type { OfflineRuntimeAdmission } from './status/status'
import { projectRemoteAppStatus } from '../../shared/remote-runtime/session-graph/cli-app-status-projection'
import { RuntimeRestartWait } from './connection/runtime-restart-wait'
import { sendLocalRuntimeRequest } from './connection/local-runtime-send'
import { attachMutationRecovery } from './connection/client-error-recovery'
import { RuntimeClientError, RuntimeRpcFailureError } from './connection/types'
import type { OrchestrationContractProbe, RuntimeCallOptions } from './connection/types'
import type { RuntimeRpcSuccess } from '../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import {
  attachDurableMutationRecovery,
  attachLegacyTerminalPromptRecovery,
  attachUnverifiedTerminalPromptRecovery,
  didAnotherRuntimeHandleTerminalPrompt
} from './connection/terminal-prompt-mutation-recovery'
import {
  createRuntimeSourceFence,
  type RuntimeSourceFence
} from './connection/runtime-source-fence'
import { ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY } from '../../shared/orchestration/orchestration-runtime-capabilities'
import { buildRuntimeRequestEnvelope } from './connection/runtime-request-envelope'
import type { RemoteRuntimeCompatGate } from './connection/remote-runtime-compat-gate'
import { OrchestrationRequestEvidence } from '../orchestration/identity/orchestration-compatibility-envelope'
import { resolveRuntimeMethodTimeoutMs } from './connection/runtime-request-timeout'
import {
  buildOrchestrationRecoveryCommand,
  resolveOrchestrationCliExecutable
} from '../orchestration/recovery/orchestration-recovery-command'

// The host records the launched agent in the caller's chat; older hosts ignore the evidence.

const loadOpenLocalOrca = async () => await import('./app-launch/open-local-orca.js')
const loadRemoteRuntimeCompatGate = async () =>
  await import('./connection/remote-runtime-compat-gate.js')
const loadRuntimeEnvironmentUsageRecord = async () =>
  await import('../../shared/remote-runtime/host-store/runtime-environment-usage-record.js')
const loadRuntimeRemotePairing = async () => await import('./pairing/runtime-remote-pairing.js')
const loadWebSocketTransport = async () => await import('./connection/websocket-transport.js')

export class RuntimeClient {
  readonly userDataPath: string
  private remote: Promise<PairedRuntimeConnection | null> | undefined
  private readonly resolveRemote: () => Promise<PairedRuntimeConnection | null>
  private readonly remoteSelected: boolean
  readonly environmentSelector: string | null
  private readonly originalArgs: readonly string[] | undefined
  private remoteCompat: Promise<RemoteRuntimeCompatGate> | null = null
  private orchestrationContractCheck: Promise<OrchestrationContractProbe> | null = null
  private readonly requestEvidence = new OrchestrationRequestEvidence(process.env)
  private readonly runtimeSourceFence: RuntimeSourceFence
  private readonly restartWait: RuntimeRestartWait

  // Browser session cold starts can take 15–30 seconds; allow time for initialization.
  constructor(
    userDataPath = getDefaultUserDataPath(),
    private readonly requestTimeoutMs = 60_000,
    remotePairingCode = process.env.ORCA_PAIRING_CODE ?? process.env.ORCA_REMOTE_PAIRING ?? null,
    environmentSelector = process.env.ORCA_ENVIRONMENT ?? null,
    private readonly cliExecutable = resolveOrchestrationCliExecutable(),
    originalArgs?: readonly string[]
  ) {
    this.userDataPath = userDataPath
    this.environmentSelector = environmentSelector
    this.originalArgs = originalArgs ? [...originalArgs] : undefined
    this.remoteSelected = Boolean(remotePairingCode || environmentSelector)
    this.resolveRemote = async () => {
      const { resolveRemoteConnection } = await loadRuntimeRemotePairing()
      return await resolveRemoteConnection(userDataPath, remotePairingCode, environmentSelector)
    }
    this.runtimeSourceFence = createRuntimeSourceFence(process.env, userDataPath, requestTimeoutMs)
    this.restartWait = new RuntimeRestartWait(userDataPath)
  }

  private getRemoteCompat(): Promise<RemoteRuntimeCompatGate> {
    this.remoteCompat ??= loadRemoteRuntimeCompatGate()
      .then(
        ({ RemoteRuntimeCompatGate }) =>
          new RemoteRuntimeCompatGate(this.userDataPath, this.environmentSelector)
      )
      .catch((error) => {
        this.remoteCompat = null
        throw error
      })
    return this.remoteCompat
  }

  get isRemote(): boolean {
    return this.remoteSelected
  }

  async call<TResult>(
    method: string,
    params?: unknown,
    options?: RuntimeCallOptions
  ): Promise<RuntimeRpcSuccess<TResult>> {
    const effectiveTimeoutMs =
      options?.timeoutMs ?? resolveRuntimeMethodTimeoutMs(method, params, this.requestTimeoutMs)
    const orchestrationMutation = isOrchestrationMutation(method, params)
    const terminalPromptMutation = isTerminalPromptMutation(method, params)
    const legacyTerminalPrompt = options?.legacyTerminalPrompt === true && terminalPromptMutation
    const durableMutation = !legacyTerminalPrompt && isDurableMutation(method, params)
    const orchestrationRequestId = durableMutation
      ? (options?.orchestrationRequestId ?? randomUUID())
      : undefined
    const originalCommand = durableMutation
      ? buildOrchestrationRecoveryCommand(method, params, this.cliExecutable, this.originalArgs)
      : undefined
    const recover = (error: unknown, targetRuntimeId: string | null) => {
      if (legacyTerminalPrompt) {
        return attachLegacyTerminalPromptRecovery(error)
      }
      if (
        terminalPromptMutation &&
        options?.terminalPromptPreflight &&
        didAnotherRuntimeHandleTerminalPrompt(
          error,
          options.terminalPromptPreflight.runtimeId,
          targetRuntimeId
        )
      ) {
        return attachUnverifiedTerminalPromptRecovery(error)
      }
      return attachDurableMutationRecovery(error, orchestrationRequestId, originalCommand, method)
    }
    if (orchestrationMutation) {
      try {
        await this.ensureOrchestrationContractCompatible(effectiveTimeoutMs)
      } catch (error) {
        // A caller-chosen request id is the only rerun handle, so keep it when the probe fails first.
        throw options?.orchestrationRequestId
          ? attachMutationRecovery(error, orchestrationRequestId, originalCommand, true)
          : error
      }
    }
    const compatibilityEnvelope = this.requestEvidence.envelopeFor(method, {
      remote: this.remoteSelected,
      mutation: orchestrationMutation,
      requestId: orchestrationRequestId
    })
    const envelope = buildRuntimeRequestEnvelope(
      method,
      options,
      orchestrationRequestId,
      compatibilityEnvelope
    )
    if (this.remoteSelected) {
      const usageRecordPromise = this.environmentSelector
        ? loadRuntimeEnvironmentUsageRecord()
        : null
      void usageRecordPromise?.catch(() => undefined)
      const [transport, remoteCompat] = await Promise.all([
        loadWebSocketTransport(),
        this.getRemoteCompat()
      ])
      let response
      try {
        response = await remoteCompat.send<TResult>({
          transport,
          connection: (await (this.remote ??= this.resolveRemote()))!,
          method,
          params,
          timeoutMs: effectiveTimeoutMs,
          signal: options?.signal,
          envelope,
          requestSelection: options?.requestSelection
        })
      } catch (error) {
        throw recover(error, null)
      }
      if (response.ok === false) {
        throw recover(new RuntimeRpcFailureError(response), null)
      }
      if (this.environmentSelector && usageRecordPromise) {
        try {
          const { recordRuntimeEnvironmentUsage } = await usageRecordPromise
          recordRuntimeEnvironmentUsage(this.userDataPath, this.environmentSelector, {
            runtimeId: response._meta.runtimeId
          })
        } catch (error) {
          console.warn(
            `Skipped last-used bookkeeping for runtime environment ${this.environmentSelector}:`,
            error instanceof Error ? error.message : error
          )
        }
      }
      return response
    }
    const { metadata, response } = await sendLocalRuntimeRequest<TResult>({
      userDataPath: this.userDataPath,
      fence: this.runtimeSourceFence,
      restartWait: this.restartWait,
      method,
      params,
      timeoutMs: effectiveTimeoutMs,
      envelope,
      requestSelection: options?.requestSelection,
      pinnedRuntimeId: options?.preflightRuntimeId ?? options?.terminalPromptPreflight?.runtimeId,
      recover
    })
    if (response.ok === false) {
      throw recover(new RuntimeRpcFailureError(response), metadata.runtimeId ?? null)
    }
    return response
  }

  async getCliStatus(): Promise<RuntimeRpcSuccess<CliStatusResult>> {
    if (this.remoteSelected) {
      const response = await this.call<RuntimeStatus>('status.get')
      const remoteCompat = await this.getRemoteCompat()
      remoteCompat.noteVerifiedStatus(response.result)
      const graphState = response.result.graphStatus
      return {
        id: response.id,
        ok: true,
        result: {
          target: {
            kind: 'environment',
            environment: this.environmentSelector ?? 'pairing-code'
          },
          app: projectRemoteAppStatus(response.result),
          runtime: {
            state: graphState === 'ready' ? 'ready' : 'graph_not_ready',
            reachable: true,
            connectionState: runtimeHostConnectionState({
              hasStatusEntry: true,
              status: response.result
            }),
            runtimeId: response.result.runtimeId,
            ...(response.result.appVersion ? { appVersion: response.result.appVersion } : {}),
            ...(response.result.remoteUpdateSupport
              ? { remoteUpdateSupport: response.result.remoteUpdateSupport }
              : {}),
            ...(response.result.capabilities ? { capabilities: response.result.capabilities } : {}),
            ...(response.result.degradations ? { degradations: response.result.degradations } : {})
          },
          graph: {
            state: graphState
          }
        },
        _meta: response._meta
      }
    }
    return getCliStatus(this.userDataPath)
  }

  async getOfflineRuntimeAdmission(): Promise<OfflineRuntimeAdmission> {
    if (this.remoteSelected) {
      const status = await this.getCliStatus()
      return {
        reachable: status.result.runtime.reachable,
        legacyPidRunning: status.result.app.running,
        pid: status.result.app.pid ?? null
      }
    }
    return getOfflineRuntimeAdmission(this.userDataPath)
  }

  async ensureOrchestrationContractCompatible(ms = 15_000): Promise<OrchestrationContractProbe> {
    if (!this.orchestrationContractCheck) {
      this.orchestrationContractCheck = this.checkOrchestrationContract(ms).catch((err) => {
        // Failed probes must be retried after transient outages.
        this.orchestrationContractCheck = null
        throw err
      })
    }
    return this.orchestrationContractCheck
  }

  private async checkOrchestrationContract(timeoutMs: number): Promise<OrchestrationContractProbe> {
    const response = await this.call<RuntimeStatus>('status.get', undefined, { timeoutMs })
    if (this.remoteSelected) {
      const remoteCompat = await this.getRemoteCompat()
      remoteCompat.noteVerifiedStatus(response.result)
    }
    const capabilities = response.result.capabilities ?? []
    if (!capabilities.includes(ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY)) {
      throw new RuntimeClientError(
        'orchestration_migration_required',
        'The connected Orca runtime does not support the current orchestration contract. No effects were applied.',
        orchestrationMigrationData('runtime_capability_missing')
      )
    }
    return { capabilities, runtimeId: response._meta?.runtimeId }
  }

  async openOrca(timeoutMs = 15_000): Promise<RuntimeRpcSuccess<CliStatusResult>> {
    if (this.remoteSelected) {
      return this.getCliStatus()
    }
    reenterPackagedElectron()
    const { openLocalOrca } = await loadOpenLocalOrca()
    return openLocalOrca(
      () => this.getCliStatus(),
      (options) => this.call<{ requested: boolean }>('desktop.openWindowInBackground', {}, options),
      timeoutMs
    )
  }
}
