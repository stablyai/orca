import type { RpcMethodName } from '#shared/rpc-contract/rpc-params-catalog.generated'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import type {
  ParamsThen,
  TypedReplyMethod,
  UntypedReplyMethod
} from '#shared/rpc-contract/rpc-typed-call'
import type { RpcSendParams } from '#shared/rpc-contract/rpc-send-params'
import type { RuntimeRpcResponse } from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import { parseRelayedWslHostEnvironmentId } from '#shared/remote-runtime/relay/relayed-wsl-host-id'
import { isRecoverableRemoteRuntimeConnectionError } from '#shared/remote-runtime/remote-runtime-client-error-classification'
import { relistRelayedWslHostAfterWake } from '@/runtime/hosts/relayed-wsl-hosts/relayed-wsl-host-catalog'
import {
  isPairingRefusedError,
  RuntimeRpcCallError,
  unwrapRuntimeRpcResult
} from '@/runtime/rpc/calls/runtime-rpc-result'
import { callAcceptedServer } from '@/runtime/rpc/compatibility/too-old-servers'
import { refreshRuntimeEnvironmentsAfterPairingChange } from '@/runtime/rpc/environment-revisions/runtime-environment-pairing-refresh'
import type { RemoteRuntimePtyRecoveryState } from '../recovery/remote-runtime-pty-recovery-state'
import type { captureRemotePanePairing } from '../remote-runtime-pane-pairing'
import type { RelayedCallTags, UserWake } from './user-wake'

type PaneHostCall = {
  <Method extends TypedReplyMethod>(
    method: Method,
    ...rest: ParamsThen<RpcSendParams<Method>, [timeoutMs?: number]>
  ): Promise<RpcResultByMethod[Method]>
  <TResult, Method extends RpcMethodName = RpcMethodName>(
    method: UntypedReplyMethod<Method, RpcMethodName>,
    params?: unknown,
    timeoutMs?: number
  ): Promise<NoInfer<TResult>>
}

/** The pane's calls to its host: each one checks the pairing on both sides of the wait and says who asked. */
export class PaneHostCalls {
  private lastFailure: string | null = null

  constructor(
    private readonly environmentId: string,
    private readonly pairing: Pick<
      ReturnType<typeof captureRemotePanePairing>,
      'requireCurrentRevision'
    >,
    private readonly userWake: Pick<UserWake, 'callTags' | 'stopsWhenRefused'>,
    private readonly recovery: Pick<
      RemoteRuntimePtyRecoveryState,
      'currentPhase' | 'currentEpoch' | 'isCurrent' | 'markDisconnected'
    >
  ) {}

  /** Why the user's last try failed, or the pairing was refused; shown once the pane stops retrying. */
  get failure(): string | null {
    return this.lastFailure
  }

  clearFailure(): void {
    this.lastFailure = null
  }

  // Why relayed only: this computer's own WSL hosts wake just for calls tagged `wake`, and a background call can't wait on one.
  get isRelayed(): boolean {
    return parseRelayedWslHostEnvironmentId(this.environmentId) !== null
  }

  // Why fields, not methods: lookups are handed one of these two.
  readonly call: PaneHostCall = async <TResult>(
    method: string,
    params?: unknown,
    timeoutMs?: number
  ): Promise<TResult> => this.send(method, params, timeoutMs)

  /** Recovery on its own must not start a WSL host Orca stopped idle; only the user's gesture may. */
  readonly callForRecovery: PaneHostCall = async <TResult>(
    method: string,
    params?: unknown,
    timeoutMs?: number
  ): Promise<TResult> => this.send(method, params, timeoutMs, this.tags(true))

  /** Like `call`, but without its own `async`, so a create sees the answer a few promise steps sooner. */
  callForCreate<Method extends TypedReplyMethod>(
    method: Method,
    params: RpcSendParams<Method>,
    timeoutMs: number
  ): Promise<RpcResultByMethod[Method]>
  callForCreate<TResult, Method extends RpcMethodName = RpcMethodName>(
    method: UntypedReplyMethod<Method, RpcMethodName>,
    params: unknown,
    timeoutMs: number
  ): Promise<NoInfer<TResult>>
  callForCreate<TResult>(method: string, params: unknown, timeoutMs: number): Promise<TResult> {
    return this.send(method, params, timeoutMs)
  }

  /** For a read the pane can do without: its refusal must not end an attempt the host's other answers let go on. */
  callOptional<Method extends TypedReplyMethod>(
    method: Method,
    params: RpcSendParams<Method>
  ): Promise<RpcResultByMethod[Method]>
  callOptional<TResult, Method extends RpcMethodName = RpcMethodName>(
    method: UntypedReplyMethod<Method, RpcMethodName>,
    params: unknown
  ): Promise<NoInfer<TResult>>
  callOptional<TResult>(method: string, params: unknown): Promise<TResult> {
    return this.send(method, params, undefined, undefined, true)
  }

  async closeTerminal(handle: string): Promise<void> {
    try {
      await this.send('terminal.close', { terminal: handle }, undefined, {})
    } catch {
      // Best-effort parity with local disconnect/kill.
    }
  }

  private async send<TResult>(
    method: string,
    params: unknown,
    timeoutMs = 15_000,
    // The first open is the user's; once it fails, every repeat is the pane's own until they ask again.
    tags = this.tags(this.recovery.currentPhase !== 'idle'),
    optionalRead = false
  ): Promise<TResult> {
    const recoveryEpoch = this.recovery.currentEpoch
    const response = await callAcceptedServer({
      selector: this.environmentId,
      method,
      params,
      timeoutMs,
      ...tags,
      expectedEnvironmentPairingRevision: this.pairing.requireCurrentRevision()
    })
    this.pairing.requireCurrentRevision()
    try {
      const result = unwrapRuntimeRpcResult(response as RuntimeRpcResponse<TResult>)
      if (tags.wake) {
        void relistRelayedWslHostAfterWake(this.environmentId)
      }
      return result
    } catch (error) {
      if (isPairingRefusedError(error)) {
        this.lastFailure = error.message
      } else if (tags.wake && !optionalRead) {
        this.noteWakeFailure(error, recoveryEpoch)
      }
      // Why await: the caller's retry must read the new revision, not race the catalog re-read.
      await refreshRuntimeEnvironmentsAfterPairingChange(error)
      throw error
    }
  }

  private tags(automatic: boolean): RelayedCallTags {
    return this.isRelayed ? this.userWake.callTags(automatic) : {}
  }

  // A host still starting (a timeout) keeps its retries; one that refused the user would only be refused again.
  private noteWakeFailure(error: unknown, recoveryEpoch: number): void {
    if (
      !(error instanceof RuntimeRpcCallError) ||
      !isRecoverableRemoteRuntimeConnectionError(error) ||
      !this.recovery.isCurrent(recoveryEpoch)
    ) {
      return
    }
    this.lastFailure = error.message
    if (this.userWake.stopsWhenRefused && error.code === 'remote_runtime_unavailable') {
      this.recovery.markDisconnected()
    }
  }
}
