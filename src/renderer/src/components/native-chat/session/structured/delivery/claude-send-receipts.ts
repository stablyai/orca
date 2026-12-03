import { useCallback, useEffect, useSyncExternalStore } from 'react'
import { agentJournalSubmissionKey } from '../../../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { RuntimeClientTarget } from '../../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { subscribeClaudeSendReceipts } from '@/runtime/native-chat/requests/structured-agent-session-subscriptions'

// Rows whose send Claude reported holding, by row key. Memory only and apart from the transcript's
// caches: a receipt wakes only its own row and the working line, and a lost one leaves "Sending…"
// until the echo, as before.
const MAX_HELD = 256
const received = new Set<string>()
const listeners = new Map<string, Set<() => void>>()

export function noteClaudeSendReceived(clientMessageId: string): void {
  const rowKey = agentJournalSubmissionKey(clientMessageId)
  if (received.has(rowKey)) {
    return
  }
  received.add(rowKey)
  if (received.size > MAX_HELD) {
    received.delete(received.values().next().value!)
  }
  listeners.get(rowKey)?.forEach((listener) => listener())
}

function subscribeRow(rowKey: string, listener: () => void): () => void {
  const rowListeners = listeners.get(rowKey) ?? new Set()
  rowListeners.add(listener)
  listeners.set(rowKey, rowListeners)
  return () => {
    rowListeners.delete(listener)
    if (rowListeners.size === 0 && listeners.get(rowKey) === rowListeners) {
      listeners.delete(rowKey)
    }
  }
}

const NO_SUBSCRIPTION = (): (() => void) => () => {}

/** Whether Claude reported holding this row's send; false for no row. */
export function useClaudeSendReceived(rowKey: string | undefined): boolean {
  const subscribe = useCallback(
    (listener: () => void) =>
      rowKey === undefined ? NO_SUBSCRIPTION() : subscribeRow(rowKey, listener),
    [rowKey]
  )
  return useSyncExternalStore(subscribe, () => rowKey !== undefined && received.has(rowKey))
}

/** Each mounted local Claude transcript is one reader the host counts while it stays attached. */
export function useClaudeSendReceiptStream(
  target: RuntimeClientTarget,
  agent: string,
  chatSessionId: string | undefined
): void {
  const sessionId = target.kind === 'local' && agent === 'claude' ? chatSessionId : undefined
  useEffect(() => {
    if (!sessionId) {
      return
    }
    let stopped = false
    let unsubscribe = (): void => {}
    void subscribeClaudeSendReceipts(sessionId, noteClaudeSendReceived)
      .then((subscription) => {
        if (stopped) {
          subscription.unsubscribe()
        } else {
          unsubscribe = subscription.unsubscribe
        }
      })
      .catch(() => {})
    return () => {
      stopped = true
      unsubscribe()
    }
  }, [sessionId])
}
