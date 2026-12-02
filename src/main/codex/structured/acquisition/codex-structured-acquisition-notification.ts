import { readRecord } from '../../app-server/codex-item-field-readers'
import type { CodexAppServerConnectionHandlers } from '../../app-server/codex-app-server-connection-types'
import type { CodexAcquisitionWindow } from './codex-structured-acquisition-window'
import type { CodexDispatchEchoes } from '../turns/codex-structured-dispatch-echo'
import type { CodexStructuredNotificationRetry } from '../session-lifecycle/codex-structured-notification-retry'
import {
  CODEX_RECEIPT_TIMED_METHODS,
  type CodexAcquisitionAttempt,
  type CodexStructuredLaunch,
  type CodexStructuredSessionAdapterDeps
} from '../session-lifecycle/codex-structured-session-state'
import type { StructuredAgentSessionAcquireInput } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import { CODEX_ACCOUNT_RATE_LIMITS_UPDATED } from '../../../rate-limits/providers/codex/codex-rate-limit-window-classification'
import {
  codexThreadIsActive,
  readCodexThreadId
} from '../../app-server/codex-structured-thread-facts'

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
  usage?: {
    launch: CodexStructuredLaunch
    acquireInput: StructuredAgentSessionAcquireInput
    attempt: CodexAcquisitionAttempt
    bind: CodexStructuredSessionAdapterDeps['bindAccountRateLimits']
  }
}): NonNullable<CodexAppServerConnectionHandlers['onNotification']> {
  const { usage } = input
  const location = usage?.acquireInput.launch?.location
  const launch = usage?.launch
  const usageHome =
    location?.executionHostId === 'local' &&
    location.wslDistro === null &&
    !launch?.customCommand &&
    !launch?.env?.CODEX_API_KEY?.trim() &&
    !launch?.env?.OPENAI_API_KEY?.trim() &&
    !launch?.env?.OPENAI_BASE_URL?.trim()
      ? launch?.codexHome
      : undefined
  const report = usageHome ? usage?.bind?.(usageHome) : undefined
  return (method, params) => {
    if (
      method === CODEX_ACCOUNT_RATE_LIMITS_UPDATED &&
      report &&
      usage &&
      !usage.attempt.cancelled &&
      typeof params === 'object' &&
      params !== null
    ) {
      report(params)
    }
    const observedAt = CODEX_RECEIPT_TIMED_METHODS.has(method) ? input.now() : undefined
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
          dispatchSequenceAtReceipt
        ),
      Buffer.byteLength(JSON.stringify(params ?? null), 'utf8')
    )
  }
}
