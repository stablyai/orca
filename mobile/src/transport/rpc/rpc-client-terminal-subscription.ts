import { buildStreamUnsubscribe } from '../../../../src/shared/remote-runtime/relay/client/relay-stream-unsubscribe'
import type { RpcClient } from './rpc-client-contract'
import type { RpcStreamSubscribeOptions } from './rpc-client-stream-request'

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

export const isTerminalSubscribedAck = (r: unknown): boolean =>
  typeof r === 'object' && r !== null && 'type' in r && r.type === 'subscribed'
export function stripTerminalSubscribeIntentForReplay(stream: MutableStreamRequest): void {
  const p = stream.params
  if (stream.method === 'terminal.subscribe' && p && typeof p === 'object' && 'intent' in p) {
    stream.params = Object.fromEntries(Object.entries(p).filter(([k]) => k !== 'intent'))
  }
}
type LogicalSub = MutableStreamRequest & {
  listener: (r: unknown) => void
  options?: RpcStreamSubscribeOptions
}
export function attachLogicalSubscription(session: RpcClient, r: LogicalSub, live: () => boolean) {
  const onData = (v: unknown) => {
    if (live()) {
      if (isTerminalSubscribedAck(v)) {
        stripTerminalSubscribeIntentForReplay(r)
      }
      r.listener(v)
    }
  }
  return session.subscribe(r.method, r.params, onData, r.options)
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
