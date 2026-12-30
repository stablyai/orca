import {
  AGENT_SESSION_LIVE_TEXT_VIEWER_RUNTIME_CAPABILITY,
  AGENT_SESSION_PROMPT_SUGGESTIONS_RUNTIME_CAPABILITY,
  AGENT_SESSION_SUBAGENT_ROWS_RUNTIME_CAPABILITY,
  AGENT_SESSION_SUBSCRIBE_INSTALLS_HOST_RUNTIME_CAPABILITY,
  AGENT_SESSION_TEXT_APPEND_RUNTIME_CAPABILITY,
  AGENT_SESSION_TOOL_OUTPUT_APPEND_RUNTIME_CAPABILITY
} from '#shared/agent-session/capabilities/agent-session-runtime-capabilities'
import {
  type AgentSessionTextAppendCapabilities,
  agentSessionTextAppendRequest
} from '#shared/agent-session/view/live-read/agent-session-text-append'
import {
  AGENT_SESSION_HISTORY_MAX_LIMIT,
  type AgentSessionPromptSuggestion,
  type AgentSessionSubscribeEvent
} from '#shared/agent-session/agent-session-wire'
import type { AgentJournalCursor } from '#shared/agent-session/journal/agent-session-journal-identity'
import type { StructuredAgentSessionState } from '#shared/agent-session/view/live-read/structured-agent-session-reducer'
import { mobileStructuredAgentSessionWorking } from './mobile-structured-agent-session-working'
import {
  decodeHostStatusReply,
  hostConnectionEpoch,
  readHostStatusReply
} from '../../../query/host-status-query'
import {
  readRuntimeStatusProbe,
  recordRuntimeStatusProbe
} from '../../../transport/connection/runtime-status-probe'
import { hostStatusSchema } from '../../../transport/hosts/host-status-reply-schema'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import { RPC_REQUEST_MIN_ACK_MS } from '../../../transport/rpc/rpc-request-budget'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'

export type HostSubscribeCapabilities = {
  textAppend: AgentSessionTextAppendCapabilities | null
  promptSuggestions: boolean
  liveTextViewer: boolean
  subscribeInstallsHost: boolean
  /** History reads may ask for every agent's rows. */
  subagentRows: boolean
}

function decodeSubscribeCapabilities(advertised: readonly string[]): HostSubscribeCapabilities {
  return {
    textAppend: agentSessionTextAppendRequest({
      textAppend: advertised.includes(AGENT_SESSION_TEXT_APPEND_RUNTIME_CAPABILITY),
      toolOutputAppend: advertised.includes(AGENT_SESSION_TOOL_OUTPUT_APPEND_RUNTIME_CAPABILITY)
    }),
    promptSuggestions: advertised.includes(AGENT_SESSION_PROMPT_SUGGESTIONS_RUNTIME_CAPABILITY),
    liveTextViewer: advertised.includes(AGENT_SESSION_LIVE_TEXT_VIEWER_RUNTIME_CAPABILITY),
    subscribeInstallsHost: advertised.includes(
      AGENT_SESSION_SUBSCRIBE_INSTALLS_HOST_RUNTIME_CAPABILITY
    ),
    subagentRows: advertised.includes(AGENT_SESSION_SUBAGENT_ROWS_RUNTIME_CAPABILITY)
  }
}

// A chat-only read omits browser setup, so keep its answer out of the full host status.
const relayedCapabilities = new WeakMap<
  RpcClient,
  { epoch: string; value: HostSubscribeCapabilities }
>()

export function cachedHostSubscribeCapabilities(
  client: RpcClient
): HostSubscribeCapabilities | null {
  let status = readRuntimeStatusProbe(client)
  const shell =
    status === undefined ? hostStatusSchema.safeParse(client.getShellHostStatus?.()) : null
  if (shell?.success) {
    status = shell.data
  }
  // A recorded null probe means the probe already failed; keep empty caps instead of re-probing.
  if (status !== undefined) {
    return decodeSubscribeCapabilities(status?.capabilities ?? [])
  }
  const saved = relayedCapabilities.get(client)
  return saved?.epoch === hostConnectionEpoch(client) ? saved.value : null
}

// Read alongside or before subscribe so the first open knows which capabilities the host accepts.
export async function hostSubscribeCapabilities(
  client: RpcClient,
  timeoutMs = 15_000
): Promise<HostSubscribeCapabilities> {
  const cached = cachedHostSubscribeCapabilities(client)
  if (cached) {
    return cached
  }
  const epoch = hostConnectionEpoch(client)
  const relayed = client.requestRoute?.(undefined).intermediary
  const reply = await readHostStatusReply(client, {
    timeoutMs,
    failWhenDisconnected: true,
    // A chat can resume without waiting for the desktop to start a browser for the server.
    ...(relayed && { envelope: { skipBrowserHost: true } })
  }).catch(() => null)
  if (hostConnectionEpoch(client) !== epoch) {
    return cachedHostSubscribeCapabilities(client) ?? decodeSubscribeCapabilities([])
  }
  const landed = reply ? decodeHostStatusReply(reply) : null
  const value = decodeSubscribeCapabilities(landed?.status?.capabilities ?? [])
  if (landed) {
    if (relayed) {
      relayedCapabilities.set(client, { epoch, value })
    } else {
      recordRuntimeStatusProbe(client, landed.status)
    }
  }
  return value
}

/** An older page before `cursor`, with what is left of the tap's budget once discovery has spent its share; null when too
 *  little is left. Every agent's rows where the host takes the ask, as the live read gets them, decided after discovery
 *  rather than from a possibly empty cache, so a page never drops child rows the live read keeps. */
export async function olderHistoryPage(
  client: RpcClient,
  sessionId: string,
  cursor: AgentJournalCursor,
  timeoutMs: number,
  /** The reader asks for every agent's rows on its live read too. */
  subagentRows: boolean
) {
  const deadline = Date.now() + timeoutMs
  // Discovery may join a status read already out under its own longer timeout; stop waiting, let it land.
  const caps = await withTimeout(hostSubscribeCapabilities(client, timeoutMs), timeoutMs, null)
  const left = deadline - Date.now()
  if (!caps || left < RPC_REQUEST_MIN_ACK_MS) {
    return null
  }
  const params = {
    sessionId,
    direction: 'before' as const,
    cursor,
    limit: AGENT_SESSION_HISTORY_MAX_LIMIT,
    ...(subagentRows && caps.subagentRows ? { subagentRows: 1 as const } : {})
  }
  return { params, timeoutMs: left }
}

export type PromptSuggestionNegotiation = {
  sessionKey: string
  client: RpcClient
} | null

// Keeps cached suggestions hidden on reattach until this subscription delivers an explicit value (including null).
export function createPromptSuggestionGate(
  target: { sessionKey: string | null; client: RpcClient },
  isEnded: () => boolean,
  onChange: (
    next:
      | PromptSuggestionNegotiation
      | ((current: PromptSuggestionNegotiation) => PromptSuggestionNegotiation)
  ) => void
) {
  let negotiated = false
  const reset = (nextNegotiated: boolean) => {
    if (!isEnded()) {
      negotiated = nextNegotiated
      onChange(null)
    }
  }
  return {
    onOpen: (params: { capabilities?: { promptSuggestions?: 1 } }) =>
      reset(params.capabilities?.promptSuggestions === 1),
    onContactLost: () => reset(false),
    onEvent: (event: AgentSessionSubscribeEvent) => {
      if (
        !isEnded() &&
        negotiated &&
        target.sessionKey !== null &&
        event.type === 'batch' &&
        event.promptSuggestion !== undefined
      ) {
        const { sessionKey, client } = target
        onChange((current) =>
          current?.sessionKey === sessionKey && current.client === client
            ? current
            : { sessionKey, client }
        )
      }
    }
  }
}

export function liveStructuredPromptSuggestion(
  state: StructuredAgentSessionState,
  savedAt: number | null,
  queuedCount: number,
  negotiatedFor: PromptSuggestionNegotiation,
  current: {
    enabled: boolean
    connected: boolean
    showsPromptSuggestions: boolean
    sessionKey: string | null
    client: RpcClient | null
  }
): string | null {
  const negotiated =
    current.enabled &&
    current.connected &&
    current.showsPromptSuggestions &&
    current.client !== null &&
    negotiatedFor?.sessionKey === current.sessionKey &&
    negotiatedFor?.client === current.client
  const eligible =
    state.status === 'ready' &&
    savedAt === null &&
    negotiated &&
    !mobileStructuredAgentSessionWorking(state) &&
    state.nextQueuedMessageId == null &&
    queuedCount === 0
  const suggestion: AgentSessionPromptSuggestion | null | undefined = state.promptSuggestion
  const text = eligible ? suggestion?.text : undefined
  return text && text.trim() !== '' ? text : null
}
