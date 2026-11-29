import { buildNativeChatUnsubscribe } from '../../../../src/shared/native-chat/transcript/streaming/native-chat-stream-unsubscribe'

type TerminalStreamParams = {
  terminal?: unknown
}

type MutableStreamRequest = {
  method: string
  params: unknown
}

export function updateTerminalSubscriptionViewport(
  streams: Iterable<MutableStreamRequest>,
  terminal: string,
  viewport: { cols: number; rows: number }
): void {
  for (const stream of streams) {
    if (
      stream.method !== 'terminal.subscribe' ||
      !stream.params ||
      typeof stream.params !== 'object'
    ) {
      continue
    }
    const params = stream.params as TerminalStreamParams
    if (params.terminal !== terminal) {
      continue
    }
    stream.params = {
      ...stream.params,
      viewport
    }
  }
}

// Centralize method-specific unsubscribe echoes for explicit host teardown; return null when none is needed.
export function buildStreamUnsubscribe(
  method: string | undefined,
  params: unknown,
  requestId?: string
): { method: string; params: Record<string, unknown> } | null {
  if (!params || typeof params !== 'object') {
    return null
  }
  if (method === 'session.tabs.subscribe') {
    const worktree = (params as { worktree?: unknown }).worktree
    return typeof worktree === 'string'
      ? {
          method: 'session.tabs.unsubscribe',
          params: { worktree, ...(requestId ? { subscriptionId: requestId } : {}) }
        }
      : null
  }
  if (method === 'agentSession.subscribe') {
    const sessionId = (params as { sessionId?: unknown }).sessionId
    // The host keys each transcript stream by its frame id; without it every stream of the
    // session on this socket would end.
    return typeof sessionId === 'string' && requestId
      ? { method: 'agentSession.unsubscribe', params: { sessionId, subscriptionId: requestId } }
      : null
  }
  if (
    method === 'orchestration.workerApprovalsSubscribe' ||
    method === 'orchestration.workerDockSubscribe'
  ) {
    // The host names each stream by the request that opened it; this release ends either kind.
    return requestId
      ? {
          method: 'orchestration.workerApprovalsUnsubscribe',
          params: { subscriptionId: requestId }
        }
      : null
  }
  if (method === 'terminal.subscribeClaudePromptSuggestion') {
    // The host releases it by the request that opened it, on this connection; the id is unused then.
    return requestId
      ? { method: 'terminal.unsubscribe', params: { subscriptionId: requestId, requestId } }
      : null
  }
  if (method === 'nativeChat.subscribe') {
    const subscriptionId = (params as { subscriptionId?: unknown }).subscriptionId
    if (typeof subscriptionId === 'string') {
      return { method: 'nativeChat.unsubscribe', params: { subscriptionId } }
    }
    // Backward compatibility for callers that predate explicit cleanup tokens.
    const agent = (params as { agent?: unknown }).agent
    const sessionId = (params as { sessionId?: unknown }).sessionId
    return typeof agent === 'string' && typeof sessionId === 'string'
      ? buildNativeChatUnsubscribe(agent, sessionId)
      : null
  }
  return null
}

/** Direct-connection unsubscribe for the stream opened by `requestId`, or null when none is required. */
export function buildRequestStreamUnsubscribe(
  method: string | undefined,
  params: unknown,
  requestId: string
): { method: string; params: Record<string, unknown> } | null {
  if (method !== 'terminal.subscribe') {
    return buildStreamUnsubscribe(method, params, requestId)
  }
  const unsubscribeParams = buildTerminalUnsubscribeParams(params)
  // Why: `requestId` names this exact request; hosts that predate it strip it and use the slot.
  return unsubscribeParams
    ? { method: 'terminal.unsubscribe', params: { ...unsubscribeParams, requestId } }
    : null
}

export function buildTerminalUnsubscribeParams(
  params: unknown
): { subscriptionId: string; client?: { id: string } } | null {
  if (!params || typeof params !== 'object') {
    return null
  }
  const subscribeParams = params as {
    terminal?: unknown
    client?: { id?: unknown }
  }
  if (typeof subscribeParams.terminal !== 'string') {
    return null
  }
  const clientId =
    typeof subscribeParams.client?.id === 'string' ? subscribeParams.client.id : undefined
  return {
    subscriptionId: clientId ? `${subscribeParams.terminal}:${clientId}` : subscribeParams.terminal,
    ...(clientId ? { client: { id: clientId } } : {})
  }
}
