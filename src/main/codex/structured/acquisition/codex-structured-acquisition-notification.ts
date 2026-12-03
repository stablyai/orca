import { readRecord } from '../../app-server/codex-item-field-readers'
import type { CodexAppServerConnectionHandlers } from '../../app-server/codex-app-server-connection-types'
import type { CodexAcquisitionWindow } from './codex-structured-acquisition-window'
import type { CodexDispatchEchoes } from '../turns/codex-structured-dispatch-echo'
import type { CodexStructuredNotificationRetry } from '../session-lifecycle/codex-structured-notification-retry'
import type { CodexSession } from '../session-lifecycle/codex-structured-session-state'
import { CODEX_RECEIPT_TIMED_METHODS } from '../session-lifecycle/codex-structured-session-state'
import {
  codexThreadIsActive,
  readCodexThreadId
} from '../../app-server/codex-structured-thread-facts'

/** Stamp provider receipt before pre-publication buffering or retry. */
export function codexAcquisitionNotificationHandler(input: {
  acquisition: CodexAcquisitionWindow
  live?: { generation: string; session: () => CodexSession | undefined }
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
}): NonNullable<CodexAppServerConnectionHandlers['onNotification']> {
  return (method, params, replayed) => {
    const observedAt = CODEX_RECEIPT_TIMED_METHODS.has(method) ? input.now() : undefined
    const liveGeneration =
      !replayed &&
      isLiveCodexReceipt(input.acquisition) &&
      input.live?.session()?.connection === input.acquisition.connection &&
      !input.acquisition.isOverflowed
        ? input.live?.generation
        : undefined
    const dispatchSequenceAtReceipt =
      method === 'turn/started' ? input.dispatchEchoes.latestSequence() : undefined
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
          liveGeneration
        ),
      Buffer.byteLength(JSON.stringify(params ?? null), 'utf8')
    )
  }
}

function isLiveCodexReceipt(acquisition: CodexAcquisitionWindow): boolean {
  const relay = acquisition.connection?.relay
  if (relay?.reattached !== true) {
    return true
  }
  const seq = relay.recordSeq?.()
  const replayThrough = relay.replayThrough?.()
  return seq != null && replayThrough !== undefined && seq > replayThrough
}
