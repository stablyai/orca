import { isLocalChatAppSource } from '../../../../shared/connectors/chat-app-registry'
import { errorMessage } from '../../../../shared/errors/error-message'
import { DISPATCH_CAPABILITY_PREFIX } from '#shared/orchestration/dispatch-capability'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { LOCAL_CLI_RPC_CALLER } from '../callers/rpc-caller-identity'
import { OWNER_RPC_CALLER_SCOPE, type RpcCallerScope } from '../callers/rpc-caller-scope'
import { localSocketRpcCaller } from '../callers/sidecar-person-input'
import type { PairingAdminRpcContext, RpcRequest, RpcResponse } from '../core'
import type { RpcDispatcher } from '../dispatcher'
import { admitDispatchWorkerCall } from '../orchestration/callers/dispatch-worker-caller'
import type { BuildRpcError } from '../responses/rpc-response'
import type { RpcMessageContext } from '../transport'
import type { ClientAdmission } from './client-admission'
import type { LongPollAdmission } from './long-poll-admission'
import { classifyRuntimeLongPoll } from './runtime-rpc-long-poll'

// Short calls that stop on disconnect without long-poll keepalives or admission slots.
const DISCONNECT_FORWARDED_METHODS = new Set([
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

/** Calls from this computer over the runtime's own socket or named pipe, proven by the shared token or a worker's own credential. */
export class LocalRpcRequests {
  constructor(
    private readonly host: {
      authToken: string
      admission: Pick<ClientAdmission, 'isFenced' | 'refusal' | 'trackRequest'>
      longPolls: Pick<LongPollAdmission, 'admit' | 'release'>
      dispatcher: Pick<RpcDispatcher, 'dispatch' | 'dispatchStreaming'>
      runtime: OrcaRuntimeService
      buildError: BuildRpcError
      ownerPairingAdmin: () => PairingAdminRpcContext
    }
  ) {}

  // One-shot Unix requests use shared tokens from mode-0600 metadata, or a worker's own credential.
  private async answer(rawMessage: string, context?: RpcMessageContext): Promise<RpcResponse> {
    if (this.host.admission.isFenced) {
      return this.host.admission.refusal(rawMessage)
    }
    // Oversized clients arrive as empty messages before transport closes them.
    if (!rawMessage) {
      return this.host.buildError(
        'unknown',
        'request_too_large',
        'RPC request exceeds the maximum size'
      )
    }

    const parsed = this.parseAndAuth(rawMessage)
    if ('error' in parsed) {
      return parsed.error
    }
    const { callerScope } = parsed
    const admitted =
      callerScope.kind === 'dispatch-worker'
        ? await admitDispatchWorkerCall(this.host.runtime, parsed.request, context?.signal)
        : { request: parsed.request }
    if ('error' in admitted) {
      return admitted.error
    }
    const { request, authenticatedCallerFingerprint } = admitted

    const longPoll = classifyRuntimeLongPoll(request)
    const rejection = this.host.longPolls.admit(longPoll, context?.connectionId)
    if (rejection) {
      return this.host.buildError(request.id, 'runtime_busy', rejection)
    }
    if (longPoll && longPoll !== 'agent-wait') {
      // Arm keepalives for long polls that need them; local agent waits rely on socket idle suspension.
      context?.startKeepalive()
    }

    try {
      return await this.host.dispatcher.dispatch(request, {
        signal: longPoll || stopsOnDisconnect(request) ? context?.signal : undefined,
        connectionSignal: context?.signal,
        caller: localSocketRpcCaller(request),
        callerScope,
        authenticatedCallerFingerprint,
        pairingAdmin:
          callerScope.kind === 'owner' && request.method.startsWith('pairing.')
            ? this.host.ownerPairingAdmin()
            : undefined
      })
    } finally {
      this.host.longPolls.release(longPoll, context?.connectionId)
    }
  }

  /** Streaming Unix-socket dispatch for local sidecar proxies (e.g. orcad browser.screencast). */
  private async stream(
    rawMessage: string,
    reply: (response: string) => void,
    context?: RpcMessageContext
  ): Promise<void> {
    if (this.host.admission.isFenced) {
      reply(JSON.stringify(this.host.admission.refusal(rawMessage)))
      return
    }
    if (!rawMessage) {
      reply(
        JSON.stringify(
          this.host.buildError(
            'unknown',
            'request_too_large',
            'RPC request exceeds the maximum size'
          )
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
    // Only browser.screencast streams over local Unix sockets; every other method gets one reply.
    if (request.method !== 'browser.screencast') {
      reply(JSON.stringify(await this.answer(rawMessage, context)))
      return
    }
    await this.host.dispatcher.dispatchStreaming(request, reply, {
      connectionId: context?.connectionId,
      sendBinary: context?.sendBinary,
      signal: context?.signal,
      connectionSignal: context?.signal,
      caller: LOCAL_CLI_RPC_CALLER,
      callerScope
    })
  }

  readonly receive = (
    msg: string,
    reply: (response: string) => void,
    context?: RpcMessageContext
  ): void | Promise<void> => {
    const fail = (error: unknown): void => {
      const message = errorMessage(error)
      let id = 'unknown'
      try {
        const parsed = JSON.parse(msg) as { id?: unknown }
        if (typeof parsed.id === 'string' && parsed.id.length > 0) {
          id = parsed.id
        }
      } catch {}
      reply(JSON.stringify(this.host.buildError(id, 'internal_error', message)))
    }
    if (context?.sendBinary) {
      return this.host.admission.trackRequest(() => this.stream(msg, reply, context)).catch(fail)
    }
    void this.host.admission
      .trackRequest(() => this.answer(msg, context))
      .then((response) => reply(JSON.stringify(response)))
      .catch(fail)
    return undefined
  }

  private parseAndAuth(
    rawMessage: string
  ): { request: RpcRequest; callerScope: RpcCallerScope } | { error: RpcResponse } {
    let request: RpcRequest
    try {
      request = JSON.parse(rawMessage) as RpcRequest
    } catch {
      return { error: this.host.buildError('unknown', 'bad_request', 'Invalid JSON request') }
    }

    if (typeof request.id !== 'string' || request.id.length === 0) {
      return { error: this.host.buildError('unknown', 'bad_request', 'Missing request id') }
    }
    if (typeof request.method !== 'string' || request.method.length === 0) {
      return { error: this.host.buildError(request.id, 'bad_request', 'Missing RPC method') }
    }
    if (typeof request.authToken !== 'string' || request.authToken.length === 0) {
      return { error: this.host.buildError(request.id, 'unauthorized', 'Missing auth token') }
    }
    if (request.authToken === this.host.authToken) {
      return { request, callerScope: OWNER_RPC_CALLER_SCOPE }
    }
    // Only its shape is known here; admitDispatchWorkerCall finds the Dispatch that holds it.
    if (request.authToken.startsWith(DISPATCH_CAPABILITY_PREFIX)) {
      return { request, callerScope: { kind: 'dispatch-worker' } }
    }
    return { error: this.host.buildError(request.id, 'unauthorized', 'Invalid auth token') }
  }
}
