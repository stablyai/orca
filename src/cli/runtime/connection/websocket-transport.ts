import {
  AUTOMATION_CHAT_APP_MESSAGES_RUNTIME_CAPABILITY,
  AUTOMATION_TELEGRAM_MESSAGES_RUNTIME_CAPABILITY
} from '#shared/automations/automation-runtime-capabilities'
import { GOOGLE_TRIGGERS_RUNTIME_CAPABILITY } from '#shared/google/google-connect-types'
import type { PairedRuntimeConnection } from '../../../shared/remote-runtime/pairing/paired-runtime-connection'
import type {
  RuntimeRequestSelection,
  RuntimeOrchestrationEnvelope,
  RuntimeRpcResponse
} from '../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import {
  RemoteRuntimeClientError,
  stripRequestSentData
} from '../../../shared/remote-runtime/remote-runtime-client-error'
import { AGENT_LAUNCH_RUNTIME_CAPABILITY } from '../../../shared/agent-launch/contracts/agent-launch-runtime-capability'
import {
  AGENT_SESSION_COHERENT_MODEL_CATALOG_CAPABILITY,
  AGENT_SESSION_RENAME_ONLY_CLIENT_CAPABILITY,
  PI_STRUCTURED_DIALOGS_RUNTIME_CAPABILITY,
  STRUCTURED_AGENT_SESSION_REGISTERED_AGENTS_RUNTIME_CAPABILITY
} from '../../../shared/agent-session/capabilities/structured-agent-session-surface-capabilities'
import { STRUCTURED_AGENT_SESSION_RENDERER_CLIENT_CAPABILITIES } from '../../../shared/agent-session/capabilities/structured-agent-session-renderer-client-capabilities'
import {
  AGENT_SESSION_ACCEPTED_SEND_RUNTIME_CAPABILITY,
  CLAUDE_STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY,
  STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY
} from '../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import {
  REPO_SEARCH_CANONICAL_REFS_RUNTIME_CAPABILITY,
  REPO_SEARCH_QUALIFIED_REFS_RUNTIME_CAPABILITY
} from '../../../shared/remote-runtime/protocol/worktree-runtime-capabilities'
import { CLI_AGENT_CALLER_CLIENT_CAPABILITY } from '../../../shared/remote-runtime/cli-agent-caller-capability'
import {
  BOTS_CHAT_TREE_CONNECTOR_ORIGINS_CAPABILITY,
  ITEM_WAIT_ENDED_CAPABILITY,
  BOTS_ITEM_WAITING_CAPABILITY
} from '../../../shared/bot-runtime-capabilities'
import { sendRemoteRuntimeRequestOnSocket } from '../../../shared/remote-runtime/requests/remote-runtime-request-socket'
import type { RuntimeStatus } from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  RuntimeClientError,
  RuntimeConnectionLostError,
  RuntimeNeverConnectedError,
  RuntimeRpcFailureError
} from './types'
import { isRequestUnsentData } from './client-error-recovery'
import {
  RUNTIME_RPC_READ_STAGED_REPLY_METHOD,
  RUNTIME_RPC_STAGED_REPLY_CLIENT_CAPABILITY,
  type RuntimeRpcStagedReplyPart
} from '../../../shared/remote-runtime/rpc/runtime-rpc-staged-reply'
import { isEndResult } from '../../../shared/remote-runtime/control/remote-runtime-shared-control-protocol'
import { readRuntimeRpcStagedReply } from '../../../shared/remote-runtime/requests/runtime-rpc-staged-reply-read'
import { subscribeRemoteRuntimeTransport } from '../../../shared/remote-runtime/requests/remote-runtime-subscription-transport'
import type {
  RemoteRuntimeTransportSubscription,
  RemoteRuntimeTransportSubscriptionCallbacks
} from '../../../shared/remote-runtime/requests/remote-runtime-subscription-contract'

// Paired CLI callers are not exempt from the host's agent.launch or chat rename gates like the local socket is.
export const CLI_CLIENT_CAPABILITIES = [
  AGENT_LAUNCH_RUNTIME_CAPABILITY,
  REPO_SEARCH_QUALIFIED_REFS_RUNTIME_CAPABILITY,
  REPO_SEARCH_CANONICAL_REFS_RUNTIME_CAPABILITY,
  AGENT_SESSION_RENAME_ONLY_CLIENT_CAPABILITY,
  CLI_AGENT_CALLER_CLIENT_CAPABILITY,
  // Without it a paired host prints Waiting items as in_progress.
  BOTS_ITEM_WAITING_CAPABILITY,
  // Prints items' wait_ended events.
  ITEM_WAIT_ENDED_CAPABILITY,
  // Accepts Discord/Telegram/Lark/iMessage chat origins without crashing.
  BOTS_CHAT_TREE_CONNECTOR_ORIGINS_CAPABILITY,
  // Without them a paired host leaves these rules out of automations.
  GOOGLE_TRIGGERS_RUNTIME_CAPABILITY,
  AUTOMATION_CHAT_APP_MESSAGES_RUNTIME_CAPABILITY,
  AUTOMATION_TELEGRAM_MESSAGES_RUNTIME_CAPABILITY,
  // A full-page screenshot can outgrow one reply.
  RUNTIME_RPC_STAGED_REPLY_CLIENT_CAPABILITY
] as const

// `agent read`, `send`, `wait`, and model catalog reads reach chats through the host, so they serve
// every chat agent; only those requests say so, leaving how other commands launch chats unchanged.
const AGENT_READ_CLIENT_CAPABILITIES = [
  ...CLI_CLIENT_CAPABILITIES,
  STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY,
  CLAUDE_STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY,
  STRUCTURED_AGENT_SESSION_REGISTERED_AGENTS_RUNTIME_CAPABILITY,
  PI_STRUCTURED_DIALOGS_RUNTIME_CAPABILITY
] as const

// Structured chat sessions (`orca chat attach`) omit accepted-send so the host holds send replies until handover/rejection.
const STRUCTURED_SESSION_CLI_CAPABILITIES = Array.from(
  new Set([...CLI_CLIENT_CAPABILITIES, ...STRUCTURED_AGENT_SESSION_RENDERER_CLIENT_CAPABILITIES])
).filter((cap) => cap !== AGENT_SESSION_ACCEPTED_SEND_RUNTIME_CAPABILITY)
// Stream routers do not unpack staged reply descriptors; omit staged-reply on subscription sockets.
const STRUCTURED_SESSION_CLI_STREAM_CAPABILITIES = STRUCTURED_SESSION_CLI_CAPABILITIES.filter(
  (cap) => cap !== RUNTIME_RPC_STAGED_REPLY_CLIENT_CAPABILITY
)

function clientCapabilitiesFor(method: string) {
  if (method === 'agentSession.modelCatalog' || method === 'preflight.agentModels') {
    return [...AGENT_READ_CLIENT_CAPABILITIES, AGENT_SESSION_COHERENT_MODEL_CATALOG_CAPABILITY]
  }
  if (
    method.startsWith('agentSession.') &&
    method !== 'agentSession.rename' &&
    method !== 'agentSession.toolCaller'
  ) {
    return STRUCTURED_SESSION_CLI_CAPABILITIES
  }
  return method === 'agent.read' || method === 'agent.send' || method === 'agent.wait'
    ? AGENT_READ_CLIENT_CAPABILITIES
    : CLI_CLIENT_CAPABILITIES
}

export async function subscribeWebSocket<TResult>(
  connection: PairedRuntimeConnection,
  method: string,
  params: unknown,
  timeoutMs: number,
  callbacks: {
    onResponse: (response: RuntimeRpcResponse<TResult>) => void
    onError: (error: Error) => void
    onClose: () => void
  },
  options?: {
    envelope?: RuntimeOrchestrationEnvelope
    signal?: AbortSignal
    beforeSubscribe?: (
      sendRequest: (
        method: string,
        params: unknown,
        timeoutMs: number
      ) => Promise<RuntimeRpcResponse<unknown>>
    ) => Promise<void>
  }
): Promise<RemoteRuntimeTransportSubscription> {
  let handle: RemoteRuntimeTransportSubscription | null = null
  let terminated = false
  const signal = options?.signal
  const closeOnAbort = (): void => {
    if (terminated) {
      return
    }
    terminated = true
    handle?.close()
    callbacks.onClose()
  }
  const detachAbort = (): void => {
    signal?.removeEventListener('abort', closeOnAbort)
  }
  const wrapped: RemoteRuntimeTransportSubscriptionCallbacks<TResult> = {
    onResponse: (response) => {
      if (terminated) {
        return
      }
      if (response.ok === false) {
        terminated = true
        detachAbort()
        handle?.close()
        callbacks.onError(new RuntimeRpcFailureError(response))
        return
      }
      callbacks.onResponse(response)
      if (!terminated && isEndResult(response.result)) {
        terminated = true
        detachAbort()
        handle?.close()
        callbacks.onClose()
      }
    },
    onError: (error) => {
      if (terminated) {
        return
      }
      terminated = true
      detachAbort()
      callbacks.onError(new RuntimeClientError(error.code, error.message, error.data))
    },
    onClose: () => {
      if (terminated) {
        return
      }
      terminated = true
      detachAbort()
      callbacks.onClose()
    }
  }
  try {
    handle = await subscribeRemoteRuntimeTransport<TResult>(
      connection,
      method,
      params,
      timeoutMs,
      wrapped,
      {
        signal,
        envelope: options?.envelope,
        beforeSubscribe: options?.beforeSubscribe,
        clientCapabilities: method.startsWith('agentSession.')
          ? STRUCTURED_SESSION_CLI_STREAM_CAPABILITIES
          : CLI_CLIENT_CAPABILITIES.filter(
              (cap) => cap !== RUNTIME_RPC_STAGED_REPLY_CLIENT_CAPABILITY
            )
      }
    )
    if (terminated) {
      handle.close()
    } else if (signal?.aborted) {
      closeOnAbort()
    } else {
      signal?.addEventListener('abort', closeOnAbort, { once: true })
    }
    const rawClose = handle.close
    return {
      ...handle,
      close: () => {
        terminated = true
        detachAbort()
        rawClose()
      }
    }
  } catch (error) {
    if (error instanceof RemoteRuntimeClientError) {
      throw new RuntimeClientError(error.code, error.message, error.data)
    }
    throw error
  }
}

export async function sendWebSocketRequest<TResult>(
  connection: PairedRuntimeConnection,
  method: string,
  params: unknown,
  timeoutMs: number,
  envelope?: RuntimeOrchestrationEnvelope,
  signal?: AbortSignal,
  responseTimeoutMs?: number
): Promise<RuntimeRpcResponse<TResult>> {
  try {
    const response = await sendRemoteRuntimeRequestOnSocket<TResult>(
      connection,
      method,
      params,
      timeoutMs,
      envelope,
      undefined,
      signal,
      clientCapabilitiesFor(method),
      undefined,
      undefined,
      undefined,
      undefined,
      responseTimeoutMs
    ).catch(rejectFirstDial)
    return await readStagedReply(connection, response, timeoutMs, signal)
  } catch (error) {
    throw cliError(error)
  }
}

export async function sendWebSocketRequestWithStatusPreflight<TResult>(
  connection: PairedRuntimeConnection,
  method: string,
  params: unknown,
  timeoutMs: number,
  validateStatus: (response: RuntimeRpcResponse<RuntimeStatus>) => void,
  envelope?: RuntimeOrchestrationEnvelope,
  requestSelection?: RuntimeRequestSelection,
  signal?: AbortSignal,
  responseTimeoutMs?: number
): Promise<RuntimeRpcResponse<TResult>> {
  try {
    const response = await sendRemoteRuntimeRequestOnSocket<TResult>(
      connection,
      method,
      params,
      timeoutMs,
      envelope,
      validateStatus,
      signal,
      clientCapabilitiesFor(method),
      requestSelection,
      undefined,
      undefined,
      undefined,
      responseTimeoutMs
    ).catch(rejectFirstDial)
    return await readStagedReply(connection, response, timeoutMs, signal)
  } catch (error) {
    throw cliError(error)
  }
}

function cliError(error: unknown): unknown {
  if (!(error instanceof RemoteRuntimeClientError)) {
    return error
  }
  // Only a drop after the requested frame left can leave the host still working on it.
  const lost =
    error.code === 'remote_runtime_unavailable' &&
    error.pairingStage === 'runtime' &&
    !isRequestUnsentData(error.data)
  const CliError = lost ? RuntimeConnectionLostError : RuntimeClientError
  return new CliError(error.code, error.message, error.data)
}

function stagedReplyError(error: unknown): unknown {
  if (!(error instanceof RemoteRuntimeClientError)) {
    return error
  }
  const CliError =
    error.code === 'remote_runtime_unavailable' ? RuntimeConnectionLostError : RuntimeClientError
  return new CliError(error.code, error.message, stripRequestSentData(error.data))
}

// Only the request's own dial: a staged reply is read on later sockets, after the request ran.
function rejectFirstDial(error: unknown): never {
  if (error instanceof RemoteRuntimeClientError && error.pairingStage === 'connect') {
    throw new RuntimeNeverConnectedError(error.code, error.message, error.data)
  }
  throw error
}

// A host that staged a reply too large for one frame hands it back in parts, one request each.
async function readStagedReply<TResult>(
  connection: PairedRuntimeConnection,
  response: RuntimeRpcResponse<TResult>,
  timeoutMs: number,
  signal?: AbortSignal
): Promise<RuntimeRpcResponse<TResult>> {
  try {
    return await readRuntimeRpcStagedReply(response, (params) =>
      sendRemoteRuntimeRequestOnSocket<RuntimeRpcStagedReplyPart>(
        connection,
        RUNTIME_RPC_READ_STAGED_REPLY_METHOD,
        params,
        timeoutMs,
        undefined,
        undefined,
        signal,
        CLI_CLIENT_CAPABILITIES
      )
    )
  } catch (error) {
    // The primary request already ran to stage this reply; a part-fetch failure never proves it unsent.
    throw stagedReplyError(error)
  }
}
