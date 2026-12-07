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

export const isTerminalSubscribedAck = (result: unknown): boolean =>
  typeof result === 'object' && result !== null && 'type' in result && result.type === 'subscribed'

export function stripTerminalSubscribeIntentForReplay(stream: MutableStreamRequest): void {
  const { params } = stream
  if (
    stream.method === 'terminal.subscribe' &&
    params &&
    typeof params === 'object' &&
    'intent' in params
  ) {
    stream.params = Object.fromEntries(Object.entries(params).filter(([k]) => k !== 'intent'))
  }
}

export function attachLogicalSubscription<
  T extends MutableStreamRequest & {
    listener: (result: unknown) => void
    options?: RpcStreamSubscribeOptions
  }
>(session: RpcClient, record: T, isCurrent: () => boolean): () => void {
  const onData = (result: unknown) => {
    if (!isCurrent()) {
      return
    }
    if (isTerminalSubscribedAck(result)) {
      stripTerminalSubscribeIntentForReplay(record)
    }
    record.listener(result)
  }
  return session.subscribe(record.method, record.params, onData, record.options)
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
