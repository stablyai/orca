import { readRecord } from '../../app-server/codex-item-field-readers'
import type { CodexAppServerConnectionHandlers } from '../../app-server/codex-app-server-connection-types'
import { isCodexRelayReplay } from '../../app-server/codex-app-server-relay'
import type { CodexAcquisitionWindow } from './codex-structured-acquisition-window'
import type { CodexDispatchEchoes } from '../turns/codex-structured-dispatch-echo'
import type { CodexStructuredNotificationRetry } from '../session-lifecycle/codex-structured-notification-retry'
import { CODEX_RECEIPT_TIMED_METHODS } from '../session-lifecycle/codex-structured-session-state'
import {
  codexThreadIsActive,
  readCodexThreadId
} from '../../app-server/codex-structured-thread-facts'
import type { CodexRealtimeVoice } from '../realtime/codex-realtime-voice'

/** Stamp provider receipt before pre-publication buffering or retry. */
export function codexAcquisitionNotificationHandler(input: {
  acquisition: CodexAcquisitionWindow
  sessionId: string
  dispatchEchoes: CodexDispatchEchoes
  primaryThreadId: () => string | null
  notificationRetries: CodexStructuredNotificationRetry
  deliver: (
    acquisition: CodexAcquisitionWindow,
    sessionId: string,
    event: () => unknown,
    retainedBytes?: number
  ) => void
  now: () => number
  observeRealtime?: CodexRealtimeVoice['observe']
}): NonNullable<CodexAppServerConnectionHandlers['onNotification']> {
  return (method, params) => {
    // A completed item tells a live call which replies answer typed messages.
    if (method.startsWith('thread/realtime/') || method === 'item/completed') {
      input.observeRealtime?.(input.sessionId, input.acquisition.connection, method, params)
    }
    const relay = input.acquisition.connection?.relay
    const directRelayReplay = isCodexRelayReplay(relay)
    const replayedAtReceipt = directRelayReplay || relay?.replaying?.() === true
    const observedAt = CODEX_RECEIPT_TIMED_METHODS.has(method) ? input.now() : undefined
    const itemBoundary = method === 'item/started' || method === 'item/completed'
    let dispatchSequenceAtReceipt: number | undefined
    if (itemBoundary || method === 'turn/started') {
      // Replayed frames predate every dispatch in this acquisition.
      dispatchSequenceAtReceipt = directRelayReplay ? -1 : input.dispatchEchoes.latestSequence()
    }
    // Stamp status on receipt so buffering cannot reorder it relative to replies.
    const threadId = readCodexThreadId(params)
    if (method === 'thread/status/changed' && threadId && threadId === input.primaryThreadId()) {
      input.dispatchEchoes.observeStatus(codexThreadIsActive(params))
    }
    if (method === 'thread/settings/updated' && threadId && threadId === input.primaryThreadId()) {
      const settings = readRecord(readRecord(params).threadSettings)
      if (
        typeof settings.model === 'string' &&
        (typeof settings.effort === 'string' || settings.effort === null)
      ) {
        input.acquisition.appliedSettings.observe(settings)
      }
    }
    input.deliver(
      input.acquisition,
      input.sessionId,
      () =>
        input.notificationRetries.handle(
          input.sessionId,
          method,
          params,
          observedAt,
          dispatchSequenceAtReceipt,
          replayedAtReceipt
        ),
      Buffer.byteLength(JSON.stringify(params ?? null), 'utf8')
    )
  }
}
