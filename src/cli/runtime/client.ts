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
import { openLocalOrca } from './app-launch/open-local-orca'
import { getDefaultUserDataPath } from './profile/metadata'
import { getCliStatus, getOfflineRuntimeAdmission } from './status/status'
import type { OfflineRuntimeAdmission } from './status/status'
import { projectRemoteAppStatus } from '../../shared/remote-runtime/session-graph/cli-app-status-projection'
import { RuntimeRestartWait } from './connection/runtime-restart-wait'
import { sendLocalRuntimeRequest } from './connection/local-runtime-send'
import { attachMutationRecovery } from './connection/client-error-recovery'
import { RuntimeClientError, RuntimeRpcFailureError } from './connection/types'
import type { OrchestrationContractProbe, RuntimeCallOptions } from './connection/types'
import { olderServerMethodFailure, trackServerVersion } from './connection/older-server-method'
import type { RuntimeRpcSuccess } from '../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import {
  attachDurableMutationRecovery,
  attachLegacyTerminalPromptRecovery,
  attachUnverifiedTerminalPromptRecovery,
  didAnotherRuntimeHandleTerminalPrompt
} from './connection/terminal-prompt-mutation-recovery'
import { recordRuntimeEnvironmentUsage } from '../../shared/remote-runtime/host-store/runtime-environment-usage-record'
import {
  createRuntimeSourceFence,
  type RuntimeSourceFence
} from './connection/runtime-source-fence'
import { resolveRemoteConnection } from './pairing/runtime-remote-pairing'
import { ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY } from '../../shared/orchestration/orchestration-runtime-capabilities'
import { buildRuntimeRequestEnvelope } from './connection/runtime-request-envelope'
import { RemoteRuntimeCompatGate } from './connection/remote-runtime-compat-gate'
import { OrchestrationRequestEvidence } from '../orchestration/identity/orchestration-compatibility-envelope'
import * as requestTimeout from './connection/runtime-request-timeout'
import {
  isWorkerStartTimeoutWithinTimerLimit,
  resolveWorkerStartClientTimeoutMs,
  resolveWorkerStartReadinessTimeoutMs
} from '../../shared/orchestration/orchestration-timing-budgets'
import { MAX_TIMER_DELAY_MS } from '../../shared/concurrency/timer-delay'
import {
  buildOrchestrationRecoveryCommand,
  resolveOrchestrationCliExecutable
} from '../orchestration/recovery/orchestration-recovery-command'

const LONG_POLL_CLIENT_GRACE_MS = 10_000
// The host records the launched agent in the caller's chat; older hosts ignore the evidence.

const loadWebSocketTransport = async () => await import('./connection/websocket-transport.js')

export class RuntimeClient {
  readonly userDataPath: string
  private remote: Promise<PairedRuntimeConnection | null> | undefined
  private readonly resolveRemote: () => Promise<PairedRuntimeConnection | null>
  private readonly remoteSelected: boolean
  readonly environmentSelector: string | null
  private readonly originalArgs: readonly string[] | undefined
  private readonly remoteCompat: RemoteRuntimeCompatGate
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
    this.resolveRemote = async () =>
      await resolveRemoteConnection(userDataPath, remotePairingCode, environmentSelector)
    this.remoteCompat = new RemoteRuntimeCompatGate(userDataPath, environmentSelector)
    this.runtimeSourceFence = createRuntimeSourceFence(process.env, userDataPath, requestTimeoutMs)
    this.restartWait = new RuntimeRestartWait(userDataPath)
  }

  get isRemote(): boolean {
    return this.remoteSelected
  }

  async call<TResult>(
    method: string,
    params?: unknown,
    options?: RuntimeCallOptions
  ): Promise<RuntimeRpcSuccess<TResult>> {
    const effectiveTimeoutMs = options?.timeoutMs ?? this.resolveMethodTimeoutMs(method, params)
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
      const transport = await loadWebSocketTransport()
      let response
      trackServerVersion(this, this.remoteCompat)
      try {
        response = await this.remoteCompat.send<TResult>({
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
        throw recover(olderServerMethodFailure(this, response, method), null)
      }
      if (this.environmentSelector) {
        recordRuntimeEnvironmentUsage(this.userDataPath, this.environmentSelector, {
          runtimeId: response._meta.runtimeId
        })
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

  // Give server-side waits time to finish before the client transport times out.
  private resolveMethodTimeoutMs(method: string, params?: unknown): number {
    if (method === 'orchestration.workerStart') {
      const requestedValue = requestTimeout.getTimeoutMsParam(params)
      const requested = typeof requestedValue === 'number' ? requestedValue : Number(requestedValue)
      if (!isWorkerStartTimeoutWithinTimerLimit(requested)) {
        throw new RuntimeClientError(
          'invalid_argument',
          `--timeout-ms is too large for worker-start transport grace; the derived timeout must be <= ${MAX_TIMER_DELAY_MS}ms.`
        )
      }
      const readiness = resolveWorkerStartReadinessTimeoutMs(requested)
      return Math.max(resolveWorkerStartClientTimeoutMs(readiness), this.requestTimeoutMs)
    }
    // A send to a finished worker starts its follow-up, which waits as worker-start does.
    if (method === 'orchestration.send') {
      return Math.max(resolveWorkerStartClientTimeoutMs(), this.requestTimeoutMs)
    }
    if (
      (method === 'orchestration.check' && requestTimeout.isWaitingCheck(params)) ||
      method === 'terminal.wait'
    ) {
      const inner = Number(requestTimeout.getTimeoutMsParam(params))
      if (Number.isFinite(inner) && inner > 0) {
        return Math.max(inner + LONG_POLL_CLIENT_GRACE_MS, this.requestTimeoutMs)
      }
    }
    return Math.max(
      requestTimeout.artifactMethodTimeoutMs(method),
      requestTimeout.workspaceMutationTimeoutMs(method, params),
      this.requestTimeoutMs
    )
  }

  async getCliStatus(): Promise<RuntimeRpcSuccess<CliStatusResult>> {
    if (this.remoteSelected) {
      const response = await this.call<RuntimeStatus>('status.get')
      this.remoteCompat.noteVerifiedStatus(response.result)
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
          graph: { state: graphState }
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
      this.remoteCompat.noteVerifiedStatus(response.result)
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
    return openLocalOrca(
      () => this.getCliStatus(),
      (options) => this.call<{ requested: boolean }>('desktop.openWindowInBackground', {}, options),
      timeoutMs
    )
  }
}
