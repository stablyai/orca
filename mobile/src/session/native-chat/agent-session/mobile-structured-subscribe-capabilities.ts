import {
  AGENT_SESSION_LIVE_TEXT_VIEWER_RUNTIME_CAPABILITY,
  AGENT_SESSION_PROMPT_SUGGESTIONS_RUNTIME_CAPABILITY,
  AGENT_SESSION_SUBSCRIBE_INSTALLS_HOST_RUNTIME_CAPABILITY,
  AGENT_SESSION_TEXT_APPEND_RUNTIME_CAPABILITY,
  AGENT_SESSION_TOOL_OUTPUT_APPEND_RUNTIME_CAPABILITY
} from '#shared/agent-session/capabilities/agent-session-runtime-capabilities'
import {
  type AgentSessionTextAppendCapabilities,
  agentSessionTextAppendRequest
} from '#shared/agent-session/view/live-read/agent-session-text-append'
import type {
  AgentSessionPromptSuggestion,
  AgentSessionSubscribeEvent
} from '#shared/agent-session/agent-session-wire'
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

export type HostSubscribeCapabilities = {
  textAppend: AgentSessionTextAppendCapabilities | null
  promptSuggestions: boolean
  liveTextViewer: boolean
  subscribeInstallsHost: boolean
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
    )
  }
}

// The logical client is stable across reconnects and scoped by paired host and execution host.
// A chat-only read omits browser setup, so never promote these hints to full host status.
const verified = new WeakMap<RpcClient, { epoch: string; value: HostSubscribeCapabilities }>()
const refused = new WeakMap<RpcClient, string>()
const legacy = decodeSubscribeCapabilities([])

export function previousHostSubscribeCapabilities(
  client: RpcClient
): HostSubscribeCapabilities | null {
  return verified.get(client)?.value ?? null
}

export function refuseHostSubscribeCapabilities(client: RpcClient): void {
  refused.set(client, hostConnectionEpoch(client))
  verified.delete(client)
}

export function cachedHostSubscribeCapabilities(
  client: RpcClient
): HostSubscribeCapabilities | null {
  const epoch = hostConnectionEpoch(client)
  if (refused.get(client) === epoch) {
    return legacy
  }
  const saved = verified.get(client)
  let status = readRuntimeStatusProbe(client)
  // On reconnect the gate records the new init. A state frame alone can leave the old init in place.
  if (status === undefined && !saved && client.isShellHostStatusComplete?.()) {
    const shell = hostStatusSchema.safeParse(client.getShellHostStatus?.())
    if (shell.success) {
      status = shell.data
    }
  }
  if (status === null) {
    return legacy
  }
  if (status) {
    const value = decodeSubscribeCapabilities(status.capabilities ?? [])
    verified.set(client, { epoch, value })
    return value
  }
  return saved?.epoch === epoch ? saved.value : null
}

// Read alongside or before subscribe so the first open knows which capabilities the host accepts.
export async function hostSubscribeCapabilities(
  client: RpcClient
): Promise<HostSubscribeCapabilities> {
  const cached = cachedHostSubscribeCapabilities(client)
  if (cached) {
    return cached
  }
  const epoch = hostConnectionEpoch(client)
  const relayed = client.requestRoute?.(undefined).intermediary
  const reply = await readHostStatusReply(client, {
    timeoutMs: 15_000,
    failWhenDisconnected: true,
    // A chat can resume without waiting for the desktop to start a browser for the server.
    ...(relayed && { envelope: { skipBrowserHost: true } })
  }).catch(() => null)
  if (hostConnectionEpoch(client) !== epoch || refused.get(client) === epoch) {
    return legacy
  }
  const landed = reply ? decodeHostStatusReply(reply) : null
  if (landed && !relayed) {
    recordRuntimeStatusProbe(client, landed.status)
  }
  if (!landed?.status) {
    return legacy
  }
  const value = decodeSubscribeCapabilities(landed.status.capabilities ?? [])
  verified.set(client, { epoch, value })
  return value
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
