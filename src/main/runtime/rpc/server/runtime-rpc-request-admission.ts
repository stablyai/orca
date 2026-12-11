import type { RuntimeMetadata } from '../../../../shared/remote-runtime/bootstrap/runtime-bootstrap'
import { watchRuntimeMetadataOwnership } from './runtime-metadata-ownership-watch'
import { writeRuntimeMetadata } from './runtime-metadata'
import type { RpcMessageContext } from '../transport'
import type { PairingAdminRpcContext, RpcRequest, RpcResponse } from '../core'
import { errorResponse } from '../responses/rpc-response'
import { RuntimeRpcBinaryRouting } from './runtime-rpc-binary-routing'
import { classifyRuntimeLongPoll, type RuntimeLongPollClass } from './runtime-rpc-long-poll'
import { OWNER_RPC_CALLER_SCOPE, type RpcCallerScope } from '../callers/rpc-caller-scope'
import { LOCAL_CLI_RPC_CALLER } from '../callers/rpc-caller-identity'

// Short calls that stop on disconnect without long-poll keepalives or admission slots.
const DISCONNECT_FORWARDED_METHODS = new Set([
  'browser.eval',
  'linear.commentEdit',
  'linear.commentDelete'
])

export class RuntimeRpcRequestAdmission extends RuntimeRpcBinaryRouting {
  // One-shot Unix requests use shared tokens from mode-0600 metadata (design §3.1). A
  // `stream: true` request for a streaming method instead gets event replies and binary frames
  // until the handler settles; socket close aborts it through the dispatch signal.
  protected async handleUnixMessage(
    rawMessage: string,
    reply: (response: string) => void,
    context?: RpcMessageContext
  ): Promise<void> {
    // Count every client message for idle exit, from receipt until its dispatch settles.
    await this.trackClientRequest(() => this.dispatchUnixMessage(rawMessage, reply, context))
  }

  private async dispatchUnixMessage(
    rawMessage: string,
    reply: (response: string) => void,
    context?: RpcMessageContext
  ): Promise<void> {
    if (this.idleStopFenced || this.candidateFenced) {
      reply(JSON.stringify(this.idleStopRefusal(rawMessage)))
      return
    }
    // Oversized clients arrive as empty messages before transport closes them.
    if (!rawMessage) {
      reply(
        JSON.stringify(
          this.buildError('unknown', 'request_too_large', 'RPC request exceeds the maximum size')
        )
      )
      return
    }

    const parsed = this.parseAndAuth(rawMessage)
    if ('error' in parsed) {
      reply(JSON.stringify(parsed.error))
      return
    }
    const { request, callerScope } = parsed

    if (request.stream === true && this.streamingMethods.has(request.method)) {
      // Tell the transport this dispatch is a stream: its return must not end the dispatch.
      if (context) {
        context.streaming = true
      }
      await this.dispatcher.dispatchStreaming(request, reply, {
        signal: context?.signal,
        connectionId: context?.connectionId,
        caller: LOCAL_CLI_RPC_CALLER,
        callerScope,
        sendBinary: context?.sendBinary
      })
      return
    }
    reply(JSON.stringify(await this.dispatchAdmittedUnary(request, callerScope, context)))
  }

  private async dispatchAdmittedUnary(
    request: RpcRequest,
    callerScope: RpcCallerScope,
    context?: RpcMessageContext
  ): Promise<RpcResponse> {
    // Only long polls consume admission slots; short RPCs bypass (design §7).
    const longPoll = classifyRuntimeLongPoll(request)
    const rejection = this.admitLongPoll(longPoll)
    if (rejection) {
      return this.buildError(request.id, 'runtime_busy', rejection)
    }
    if (longPoll && longPoll !== 'agent-wait') {
      // Arm keepalives for long polls that need them; local agent waits rely on socket idle suspension.
      context?.startKeepalive()
    }

    try {
      return await this.dispatcher.dispatch(request, {
        signal:
          longPoll ||
          request.method.startsWith('linear.') ||
          DISCONNECT_FORWARDED_METHODS.has(request.method)
            ? context?.signal
            : undefined,
        // Unary handlers that key off the connection (e.g. clientEvents.unsubscribe's prefix
        // check) must see the same connectionId the streaming dispatch of this socket used.
        connectionId: context?.connectionId,
        connectionSignal: context?.signal,
        caller: LOCAL_CLI_RPC_CALLER,
        callerScope,
        pairingAdmin:
          callerScope.kind === 'owner' && request.method.startsWith('pairing.')
            ? this.ownerPairingAdmin()
            : undefined
      })
    } finally {
      this.releaseLongPoll(longPoll)
    }
  }

  // Pairing lives above this class in the server chain; RuntimeRpcMobilePairing provides it.
  protected ownerPairingAdmin(): PairingAdminRpcContext | undefined {
    return undefined
  }

  // Share total/ask fences across transports: preserve short-RPC slots and reserve wait/check capacity from slow asks.
  protected admitLongPoll(
    longPoll: RuntimeLongPollClass | null,
    pairedDeviceId?: string
  ): string | null {
    if (!longPoll) {
      return null
    }
    if (longPoll === 'agent-wait') {
      if (this.activeAgentWaitLongPolls >= this.agentWaitLongPollCap) {
        return 'agent.wait capacity reached; retry with backoff'
      }
      this.activeAgentWaitLongPolls += 1
      return null
    }
    if (this.activeLongPolls >= this.longPollCap) {
      return 'long-poll capacity reached; retry with backoff'
    }
    if (
      (longPoll === 'ask' || longPoll === 'browser-host') &&
      this.activeAskLongPolls + this.activeBrowserHostLongPolls >= this.specializedLongPollCap
    ) {
      return longPoll === 'ask'
        ? 'orchestration.ask capacity reached; retry with backoff'
        : 'browser-host capacity reached; retry with backoff'
    }
    if (longPoll === 'ask' && this.activeAskLongPolls >= this.askLongPollCap) {
      return 'orchestration.ask capacity reached; retry with backoff'
    }
    if (
      longPoll === 'browser-host' &&
      (this.activeBrowserHostLongPolls >= this.browserHostLongPollCap ||
        (pairedDeviceId !== undefined &&
          (this.activeBrowserHostLongPollsByDevice.get(pairedDeviceId) ?? 0) >=
            this.browserHostLongPollCapPerDevice))
    ) {
      return 'browser-host capacity reached; retry with backoff'
    }
    this.activeLongPolls += 1
    if (longPoll === 'ask') {
      this.activeAskLongPolls += 1
    } else if (longPoll === 'browser-host') {
      this.activeBrowserHostLongPolls += 1
      if (pairedDeviceId !== undefined) {
        this.activeBrowserHostLongPollsByDevice.set(
          pairedDeviceId,
          (this.activeBrowserHostLongPollsByDevice.get(pairedDeviceId) ?? 0) + 1
        )
      }
    }
    return null
  }

  protected releaseLongPoll(longPoll: RuntimeLongPollClass | null, pairedDeviceId?: string): void {
    if (!longPoll) {
      return
    }
    if (longPoll === 'agent-wait') {
      this.activeAgentWaitLongPolls = Math.max(0, this.activeAgentWaitLongPolls - 1)
      return
    }
    this.activeLongPolls = Math.max(0, this.activeLongPolls - 1)
    if (longPoll === 'ask') {
      this.activeAskLongPolls = Math.max(0, this.activeAskLongPolls - 1)
    } else if (longPoll === 'browser-host') {
      this.activeBrowserHostLongPolls = Math.max(0, this.activeBrowserHostLongPolls - 1)
      if (pairedDeviceId !== undefined) {
        const remaining = (this.activeBrowserHostLongPollsByDevice.get(pairedDeviceId) ?? 1) - 1
        if (remaining > 0) {
          this.activeBrowserHostLongPollsByDevice.set(pairedDeviceId, remaining)
        } else {
          this.activeBrowserHostLongPollsByDevice.delete(pairedDeviceId)
        }
      }
    }
  }

  protected parseAndAuth(
    rawMessage: string
  ): { request: RpcRequest; callerScope: RpcCallerScope } | { error: RpcResponse } {
    let request: RpcRequest
    try {
      request = JSON.parse(rawMessage) as RpcRequest
    } catch {
      return { error: this.buildError('unknown', 'bad_request', 'Invalid JSON request') }
    }

    if (typeof request.id !== 'string' || request.id.length === 0) {
      return { error: this.buildError('unknown', 'bad_request', 'Missing request id') }
    }
    if (typeof request.method !== 'string' || request.method.length === 0) {
      return { error: this.buildError(request.id, 'bad_request', 'Missing RPC method') }
    }
    if (typeof request.authToken !== 'string' || request.authToken.length === 0) {
      return { error: this.buildError(request.id, 'unauthorized', 'Missing auth token') }
    }
    if (request.authToken === this.authToken) {
      return { request, callerScope: OWNER_RPC_CALLER_SCOPE }
    }
    return { error: this.buildError(request.id, 'unauthorized', 'Invalid auth token') }
  }

  protected buildError(id: string, code: string, message: string): RpcResponse {
    return errorResponse(id, { runtimeId: this.runtime.getRuntimeId() }, code, message)
  }

  /** Republishes metadata lost to a dead runtime. A fenced candidate has published none, so it starts at commit. */
  protected watchMetadataOwnership(): void {
    if (this.candidateFenced || this.metadataOwnershipWatch) {
      return
    }
    this.metadataOwnershipWatch = watchRuntimeMetadataOwnership({
      userDataPath: this.userDataPath,
      ownedPid: this.pid,
      ownedRuntimeId: this.runtime.getRuntimeId(),
      pollIntervalMs: this.metadataOwnershipPollMs,
      republish: () => {
        // Never publish torn-down endpoints.
        if (this.activeTransports.length === 0) {
          return
        }
        this.writeMetadata()
      },
      onReclaim: (previous) => {
        console.warn(
          `[runtime] Reclaimed orca-runtime.json from a dead runtime (pid ${previous?.pid ?? 'none'}); republished pid ${this.pid}.`
        )
      }
    })
  }

  protected writeMetadata(): void {
    if (this.candidateFenced) {
      return
    }
    const metadata: RuntimeMetadata = {
      runtimeId: this.runtime.getRuntimeId(),
      pid: this.pid,
      transports: this.transports,
      authToken: this.authToken,
      startedAt: this.runtime.getStartedAt()
    }
    writeRuntimeMetadata(this.userDataPath, metadata)
  }
}
