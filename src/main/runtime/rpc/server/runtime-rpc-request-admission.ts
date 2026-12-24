import type { RuntimeMetadata } from '../../../../shared/remote-runtime/bootstrap/runtime-bootstrap'
import { watchRuntimeMetadataOwnership } from './runtime-metadata-ownership-watch'
import { writeRuntimeMetadata } from './runtime-metadata'
import type { RpcMessageContext } from '../transport'
import type { PairingAdminRpcContext, RpcRequest, RpcResponse } from '../core'
import { errorResponse } from '../responses/rpc-response'
import { RuntimeRpcBinaryRouting } from './runtime-rpc-binary-routing'
import { classifyRuntimeLongPoll } from './runtime-rpc-long-poll'
import { OWNER_RPC_CALLER_SCOPE, type RpcCallerScope } from '../callers/rpc-caller-scope'
import { LOCAL_CLI_RPC_CALLER } from '../callers/rpc-caller-identity'
import { isLocalChatAppSource } from '../../../../shared/connectors/chat-app-registry'
import { errorMessage } from '../../../../shared/errors/error-message'

// Short calls that stop on disconnect without long-poll keepalives or admission slots.
const DISCONNECT_FORWARDED_METHODS = new Set([
  'accounts.antigravityChatSignInStart',
  'agentTeams.tmuxCompat',
  'browser.eval',
  'google.docs.create',
  'google.drive.mkdir',
  'google.drive.move',
  'google.drive.upload',
  'linear.commentEdit',
  'linear.commentDelete'
])

function stopsOnDisconnect({ method, params }: RpcRequest): boolean {
  if (method.startsWith('linear.') || DISCONNECT_FORWARDED_METHODS.has(method)) {
    return true
  }
  // Only chats this host sends to itself: a cloud post keeps running, so its outcome is still recorded.
  return (
    method === 'connector.act' &&
    typeof params === 'object' &&
    params !== null &&
    'source' in params &&
    typeof params.source === 'string' &&
    isLocalChatAppSource(params.source)
  )
}

export class RuntimeRpcRequestAdmission extends RuntimeRpcBinaryRouting {
  // One-shot Unix requests use shared tokens from mode-0600 metadata.
  protected async handleMessage(
    rawMessage: string,
    context?: RpcMessageContext
  ): Promise<RpcResponse> {
    if (this.idleStopFenced || this.candidateFenced) {
      return this.idleStopRefusal(rawMessage)
    }
    // Oversized clients arrive as empty messages before transport closes them.
    if (!rawMessage) {
      return this.buildError('unknown', 'request_too_large', 'RPC request exceeds the maximum size')
    }

    const parsed = this.parseAndAuth(rawMessage)
    if ('error' in parsed) {
      return parsed.error
    }
    const { request, callerScope } = parsed

    // Only long polls consume admission slots; short RPCs bypass.
    const longPoll = classifyRuntimeLongPoll(request)
    const rejection = this.longPolls.admit(longPoll)
    if (rejection) {
      return this.buildError(request.id, 'runtime_busy', rejection)
    }
    if (longPoll && longPoll !== 'agent-wait') {
      // Arm keepalives for long polls that need them; local agent waits rely on socket idle suspension.
      context?.startKeepalive()
    }

    try {
      return await this.dispatcher.dispatch(request, {
        signal: longPoll || stopsOnDisconnect(request) ? context?.signal : undefined,
        connectionSignal: context?.signal,
        caller: LOCAL_CLI_RPC_CALLER,
        callerScope,
        pairingAdmin:
          callerScope.kind === 'owner' && request.method.startsWith('pairing.')
            ? this.ownerPairingAdmin()
            : undefined
      })
    } finally {
      this.longPolls.release(longPoll)
    }
  }

  /** Streaming Unix-socket dispatch for local sidecar proxies (e.g. orcad browser.screencast). */
  protected async handleStreamingMessage(
    rawMessage: string,
    reply: (response: string) => void,
    context?: RpcMessageContext
  ): Promise<void> {
    if (this.idleStopFenced || this.candidateFenced) {
      reply(JSON.stringify(this.idleStopRefusal(rawMessage)))
      return
    }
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
    // Only browser.screencast streams over local Unix sockets; keep unary methods on handleMessage.
    if (request.method !== 'browser.screencast') {
      reply(JSON.stringify(await this.handleMessage(rawMessage, context)))
      return
    }
    await this.dispatcher.dispatchStreaming(request, reply, {
      connectionId: context?.connectionId,
      sendBinary: context?.sendBinary,
      signal: context?.signal,
      connectionSignal: context?.signal,
      caller: LOCAL_CLI_RPC_CALLER,
      callerScope
    })
  }

  protected dispatchUnixMessage(
    msg: string,
    reply: (response: string) => void,
    context?: RpcMessageContext
  ): void | Promise<void> {
    const fail = (error: unknown): void => {
      const message = errorMessage(error)
      let id = 'unknown'
      try {
        const parsed = JSON.parse(msg) as { id?: unknown }
        if (typeof parsed.id === 'string' && parsed.id.length > 0) {
          id = parsed.id
        }
      } catch {}
      reply(JSON.stringify(this.buildError(id, 'internal_error', message)))
    }
    if (context?.sendBinary) {
      return this.trackClientRequest(() => this.handleStreamingMessage(msg, reply, context)).catch(
        fail
      )
    }
    void this.trackClientRequest(() => this.handleMessage(msg, context))
      .then((response) => reply(JSON.stringify(response)))
      .catch(fail)
    return undefined
  }

  // Pairing lives above this class in the server chain; OrcaRuntimeRpcServer provides it.
  protected ownerPairingAdmin(): PairingAdminRpcContext | undefined {
    return undefined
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
