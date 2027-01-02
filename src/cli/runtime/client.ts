import type { RuntimeStatus } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import { reenterPackagedElectron } from './app-launch/packaged-cli-interpreter'
import { randomUUID } from 'node:crypto'
import type { CliStatusResult } from '../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { runtimeHostConnectionState } from '../../shared/remote-runtime/host-status/runtime-host-connection-state'
import {
  isDurableMutation,
  isOrchestrationMutation,
  isTerminalPromptMutation,
  orchestrationMigrationData
} from '../../shared/orchestration/orchestration-rpc-contract'
import type { PairedRuntimeConnection } from '../../shared/remote-runtime/pairing/paired-runtime-connection'
import { getDefaultUserDataPath, readMetadata } from './profile/metadata'
import { getCliStatus, getOfflineRuntimeAdmission } from './status/status'
import type { OfflineRuntimeAdmission } from './status/status'
import { projectRemoteAppStatus } from '../../shared/remote-runtime/session-graph/cli-app-status-projection'
import { RuntimeRestartWait } from './connection/runtime-restart-wait'
import { sendLocalRuntimeRequest } from './connection/local-runtime-send'
import { attachMutationRecovery, localRefusal } from './connection/client-error-recovery'
import { RuntimeClientError, RuntimeRpcFailureError } from './connection/types'
import type { OrchestrationContractProbe, RuntimeCallOptions } from './connection/types'
import type {
  RuntimeRpcResponse,
  RuntimeRpcSuccess
} from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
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
import {
  ORCHESTRATION_CHECK_FOLLOW_RUNTIME_CAPABILITY,
  ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY
} from '../../shared/orchestration/orchestration-runtime-capabilities'
import { sendRequest } from './connection/transport'
import { buildRuntimeRequestEnvelope } from './connection/runtime-request-envelope'
import type { RemoteRuntimeCompatGate } from './connection/remote-runtime-compat-gate'
import { OrchestrationRequestEvidence } from '../orchestration/identity/orchestration-compatibility-envelope'
import {
  resolveLocalReplyTimeoutMs,
  resolveRemoteReplyTimeoutMs,
  resolveRuntimeMethodTimeoutMs
} from './connection/runtime-request-timeout'
import {
  buildOrchestrationRecoveryCommand,
  resolveOrchestrationCliExecutable
} from '../orchestration/recovery/orchestration-recovery-command'
import {
  loadOpenLocalOrca,
  loadRemoteRuntimeCompatGate,
  loadResolveRemoteConnection,
  loadWebSocketTransport
} from './client-lazy-loaders'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import type {
  TypedCallRest,
  TypedReplyMethod,
  UntypedReplyMethod
} from '#shared/rpc-contract/rpc-typed-call'
import { relayedWslRouteFor, type RelayedWslRoute } from './connection/relayed-wsl-route-id'

export class RuntimeClient {
  readonly userDataPath: string
  private remote: Promise<PairedRuntimeConnection | null> | undefined
  private readonly resolveRemote: () => Promise<PairedRuntimeConnection | null>
  private readonly remoteSelected: boolean
  private readonly relayed: RelayedWslRoute | null
  readonly environmentSelector: string | null
  private readonly originalArgs: readonly string[] | undefined
  private remoteCompat: Promise<RemoteRuntimeCompatGate> | null = null
  private orchestrationContractCheck: Promise<OrchestrationContractProbe> | null = null
  // The host records the launched agent in the caller's chat; older hosts ignore the evidence.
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
    originalArgs?: readonly string[],
    /** Off for listings, scripts' ambient servers and helpers: only a command that names its server asks. */
    private readonly mayAskWslReconnect = false
  ) {
    this.userDataPath = userDataPath
    this.environmentSelector = environmentSelector
    this.originalArgs = originalArgs ? [...originalArgs] : undefined
    this.remoteSelected = Boolean(remotePairingCode || environmentSelector)
    // A relayed WSL host is dialed through its paired machine; environmentSelector keeps its own id.
    this.relayed = relayedWslRouteFor(environmentSelector)
    const pairedSelector = this.relayed?.pairedEnvironmentId ?? environmentSelector
    this.resolveRemote = async () =>
      (await loadResolveRemoteConnection())(userDataPath, remotePairingCode, pairedSelector)
    this.runtimeSourceFence = createRuntimeSourceFence(process.env, userDataPath, requestTimeoutMs)
    this.restartWait = new RuntimeRestartWait(userDataPath)
  }

  private getRemoteCompat(): Promise<RemoteRuntimeCompatGate> {
    if (!this.remoteCompat) {
      const loading = loadRemoteRuntimeCompatGate()
        .then(
          (CompatGate) =>
            new CompatGate(
              this.userDataPath,
              this.relayed?.pairedEnvironmentId ?? this.environmentSelector,
              this.relayed,
              this.mayAskWslReconnect
            )
        )
        .catch((error: unknown) => {
          if (this.remoteCompat === loading) {
            this.remoteCompat = null
          }
          throw error
        })
      this.remoteCompat = loading
    }
    return this.remoteCompat
  }

  get isRemote(): boolean {
    return this.remoteSelected
  }

  async call<Method extends TypedReplyMethod>(
    method: Method,
    ...rest: TypedCallRest<Method, RuntimeCallOptions>
  ): Promise<RuntimeRpcSuccess<RpcResultByMethod[Method]>>
  async call<TResult, Method extends string = string>(
    method: UntypedReplyMethod<Method, string>,
    params?: unknown,
    options?: RuntimeCallOptions
  ): Promise<RuntimeRpcSuccess<NoInfer<TResult>>>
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
      ? buildOrchestrationRecoveryCommand(
          method,
          params,
          this.cliExecutable,
          method === 'orchestration.check' && this.originalArgs?.includes('--follow')
            ? followRecoveryArgs(this.originalArgs, params)
            : this.originalArgs
        )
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
          responseTimeoutMs: resolveRemoteReplyTimeoutMs(method, effectiveTimeoutMs, options),
          signal: options?.signal,
          envelope,
          requestSelection: options?.requestSelection,
          statusProbe: options?.statusProbe === true
        })
      } catch (error) {
        throw recover(error, null)
      }
      if (response.ok === false) {
        throw recover(remoteCompat.refusal(response, method), null)
      }
      return response
    }
    const { metadata, response } = await sendLocalRuntimeRequest<TResult>({
      userDataPath: this.userDataPath,
      fence: this.runtimeSourceFence,
      restartWait: this.restartWait,
      method,
      params,
      timeoutMs: resolveLocalReplyTimeoutMs(method, effectiveTimeoutMs, options),
      envelope,
      requestSelection: options?.requestSelection,
      signal: options?.signal,
      pinnedRuntimeId: options?.preflightRuntimeId ?? options?.terminalPromptPreflight?.runtimeId,
      recover
    })
    if (response.ok === false) {
      throw recover(localRefusal(response), metadata.runtimeId ?? null)
    }
    return response
  }

  /** `probe`: `orca status`/`orca open` only read a relayed WSL host's status, never waking it;
   *  every other command's status read is a person's and wakes an idle host. */
  async getCliStatus(options?: { probe?: true }): Promise<RuntimeRpcSuccess<CliStatusResult>> {
    if (this.remoteSelected) {
      const response = await this.call<Extract<RpcResultByMethod['status.get'], RuntimeStatus>>(
        'status.get',
        undefined,
        options?.probe ? { statusProbe: true } : undefined
      )
      ;(await this.getRemoteCompat()).noteVerifiedStatus(response.result)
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
    const response = await this.call<Extract<RpcResultByMethod['status.get'], RuntimeStatus>>(
      'status.get',
      undefined,
      { timeoutMs }
    )
    if (this.remoteSelected) {
      ;(await this.getRemoteCompat()).noteVerifiedStatus(response.result)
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

  async openCheckFollow(
    params: unknown,
    onEnd: (end: { kind: 'cancelled' | 'dead_reader' | 'closed' | 'error'; error?: Error }) => void,
    options?: { signal?: AbortSignal; timeoutMs?: number }
  ): Promise<{ close: () => void; mailbox: string }> {
    const refuse = (msg: string): never => {
      throw new RuntimeClientError('invalid_argument', msg)
    }
    if (this.relayed) {
      refuse(
        'Follow mode (--follow) is not supported through a relayed WSL host. Use --wait without --follow. No messages were read.'
      )
    }
    const timeoutMs = options?.timeoutMs ?? this.requestTimeoutMs
    const probe = await this.ensureOrchestrationContractCompatible(timeoutMs)
    if (!probe.capabilities.includes(ORCHESTRATION_CHECK_FOLLOW_RUNTIME_CAPABILITY)) {
      refuse(
        'The connected Orca runtime does not support --follow. Update Orca there, or use --wait without --follow. No messages were read.'
      )
    }
    const method = 'orchestration.checkFollow'
    const ev = this.requestEvidence.envelopeFor(method, {
      remote: this.remoteSelected,
      mutation: false,
      requestId: undefined
    })
    const envelope = buildRuntimeRequestEnvelope(method, undefined, undefined, ev)
    type Event = { ready?: boolean; mailbox?: string; cancelled?: boolean; timedOut?: boolean }
    const ready = Promise.withResolvers<string>()
    let settled = false
    let closed = false
    const streamAbort = new AbortController()
    const signal = options?.signal
      ? AbortSignal.any([options.signal, streamAbort.signal])
      : streamAbort.signal
    const failOrEnd = (kind: 'closed' | 'error', error?: Error): void => {
      if (!settled) {
        settled = true
        ready.reject(
          error ?? new RuntimeClientError('runtime_unavailable', 'Follow connection closed early.')
        )
      } else if (!closed) {
        onEnd({ kind, error })
      }
    }
    const onResponse = (res: RuntimeRpcResponse<Event>): void => {
      if (res.ok === false) {
        failOrEnd('error', new RuntimeRpcFailureError(res))
      } else if (res.result.ready && !settled) {
        settled = true
        ready.resolve(res.result.mailbox ?? '')
      } else if (!closed && (res.result.timedOut || res.result.cancelled)) {
        onEnd({ kind: res.result.timedOut ? 'dead_reader' : 'cancelled' })
      }
    }
    let closeTransport = (): void => streamAbort.abort()
    if (this.remoteSelected) {
      const [ws, conn] = await Promise.all([
        loadWebSocketTransport(),
        (this.remote ??= this.resolveRemote())
      ])
      const cbs = {
        onResponse,
        onError: (e: Error) => failOrEnd('error', e),
        onClose: () => failOrEnd('closed')
      }
      closeTransport = (
        await ws.openWebSocketStream<Event>(conn!, method, params, timeoutMs, cbs, {
          envelope,
          signal
        })
      ).close
    } else {
      const meta = readMetadata(this.userDataPath)
      const expected = await this.runtimeSourceFence.check(meta, method)
      void sendRequest<Event>(meta, method, params, timeoutMs, envelope, expected, {
        signal,
        onStreamResponse: onResponse
      }).then(
        () => failOrEnd('closed'),
        (e) =>
          failOrEnd(
            closed || signal.aborted ? 'closed' : 'error',
            closed || signal.aborted ? undefined : e instanceof Error ? e : new Error(String(e))
          )
      )
    }
    const close = (): void => {
      if (!closed) {
        closed = true
        closeTransport()
      }
    }
    const mailbox = await ready.promise.catch((err) => {
      close()
      throw err
    })
    return { close, mailbox }
  }

  async openOrca(timeoutMs = 15_000): Promise<RuntimeRpcSuccess<CliStatusResult>> {
    if (this.remoteSelected) {
      return this.getCliStatus({ probe: true })
    }
    reenterPackagedElectron()
    return (await loadOpenLocalOrca())(
      // openLocalOrca polls, so a hung app must not hold each read for the full status limit.
      () => getCliStatus(this.userDataPath, 1_000),
      (options) =>
        this.call<RpcResultByMethod['desktop.openWindowInBackground']>(
          'desktop.openWindowInBackground',
          {},
          options
        ),
      timeoutMs
    )
  }
}

function followRecoveryArgs(args: readonly string[], params: unknown): string[] {
  const p = typeof params === 'object' && params !== null ? params : {}
  const drop = 'ack' in p && p.ack ? ['--timeout-ms'] : ['--timeout-ms', '--ack']
  const out: string[] = []
  for (let i = 0; i < args.length; i++) {
    const a = args[i]
    if (a === '--follow' || drop.some((f) => a.startsWith(`${f}=`))) {
      continue
    }
    if (drop.includes(a)) {
      i++
    } else {
      out.push(a)
    }
  }
  if (!out.includes('--wait')) {
    out.push('--wait')
  }
  if ('timeoutMs' in p && typeof p.timeoutMs === 'number') {
    out.push('--timeout-ms', String(p.timeoutMs))
  }
  if ('run' in p && typeof p.run === 'string' && !out.includes('--run')) {
    out.push('--run', p.run)
  }
  return out
}
