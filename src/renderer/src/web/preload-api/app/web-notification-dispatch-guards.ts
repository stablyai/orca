import {
  agentSessionScopeKey,
  isAgentSessionExecutionLocation
} from '../../../../../shared/agent-session/lifecycle/agent-session-record'
import {
  isAttentionCursor,
  isStructuredAttentionOrigin,
  isStructuredAttentionRead,
  structuredPromptWasSettled,
  type StructuredAttentionState
} from '../../../../../shared/agent-session/view/agent-session-attention'
import type {
  NotificationAttentionAcknowledgement,
  NotificationDispatchRequest,
  NotificationDismissResult,
  NotificationSettings,
  StructuredNotificationRead
} from '../../../../../shared/notifications/notification-settings-types'
import { NotificationAttentionReadFrontiers } from '../../../../../shared/notifications/notification-attention-acknowledgement'
import { isQuietBotResult } from '../../../../../shared/bot-quiet-result'
import { getDefaultNotificationSettings } from '../../../../../shared/notifications/notification-settings-defaults'
import { SETTINGS_STORAGE_KEY, readJson } from '../web-storage'

export type ActiveBrowserNotification = {
  notification: Notification
  request: NotificationDispatchRequest
  id: string | undefined
  paneKey: string | undefined
}

const VALID_SOURCES: ReadonlySet<string> = new Set(['agent-task-complete', 'terminal-bell', 'test'])

function isOptionalString(value: unknown): boolean {
  return value === undefined || typeof value === 'string'
}

export function getStoredNotificationSettings(): NotificationSettings {
  const defaults = getDefaultNotificationSettings()
  const stored = readJson<{ notifications?: Partial<NotificationSettings> }>(
    SETTINGS_STORAGE_KEY,
    {}
  )
  return { ...defaults, ...stored.notifications }
}

export function isValidDispatchRequest(value: unknown): value is NotificationDispatchRequest {
  if (!value || typeof value !== 'object') {
    return false
  }
  const source = 'source' in value ? value.source : undefined
  if (typeof source !== 'string' || !VALID_SOURCES.has(source)) {
    return false
  }
  const worktreeId = 'worktreeId' in value ? value.worktreeId : undefined
  const paneKey = 'paneKey' in value ? value.paneKey : undefined
  const notificationId = 'notificationId' in value ? value.notificationId : undefined
  if (
    !isOptionalString(worktreeId) ||
    !isOptionalString(paneKey) ||
    !isOptionalString(notificationId)
  ) {
    return false
  }
  const isActiveWorktree = 'isActiveWorktree' in value ? value.isActiveWorktree : undefined
  const structuredOrigin = 'structuredOrigin' in value ? value.structuredOrigin : undefined
  return (
    (isActiveWorktree === undefined || typeof isActiveWorktree === 'boolean') &&
    (structuredOrigin === undefined || isStructuredAttentionOrigin(structuredOrigin))
  )
}

export function dedupeKeyFor(request: NotificationDispatchRequest): string {
  return JSON.stringify([
    request.executionHost,
    request.attentionKey ?? request.worktreeId ?? request.worktreeLabel ?? 'global'
  ])
}

export function isBrowserPageFocused(): boolean {
  return (
    typeof document !== 'undefined' && document.visibilityState === 'visible' && document.hasFocus()
  )
}

export function isQuietBotReply(request: NotificationDispatchRequest): boolean {
  return (
    request.source === 'agent-task-complete' &&
    request.agentBotSession === true &&
    request.agentState === 'done' &&
    (request.agentTurnOutcome === undefined || request.agentTurnOutcome === 'success') &&
    typeof request.agentLastAssistantMessage === 'string' &&
    isQuietBotResult(request.agentLastAssistantMessage)
  )
}

const MAX_SETTLED_SESSION_STATES = 256

export function createStructuredNotificationSettlement(
  dismissMatching: (
    predicate: (request: NotificationDispatchRequest) => boolean
  ) => NotificationDismissResult
) {
  const settledBySession = new Map<string, StructuredAttentionState>()
  const readFrontiers = new NotificationAttentionReadFrontiers()
  const sessionKey = (
    scope: StructuredAttentionState['scope'],
    sessionId: string,
    executionHost: StructuredAttentionState['executionHost']
  ): string => [executionHost ?? '', agentSessionScopeKey(scope), sessionId].join('\u0000')
  const recordSettledSession = (state: StructuredAttentionState): void => {
    const cursor = state.journalCursor
    if (!cursor) {
      return
    }
    const key = sessionKey(state.scope, state.sessionId, state.executionHost)
    const previous = settledBySession.get(key)?.journalCursor
    if (previous?.epoch === cursor.epoch && previous.sequence >= cursor.sequence) {
      return
    }
    settledBySession.delete(key)
    settledBySession.set(key, state)
    if (settledBySession.size > MAX_SETTLED_SESSION_STATES) {
      const oldest = settledBySession.keys().next().value
      if (oldest !== undefined) {
        settledBySession.delete(oldest)
      }
    }
  }
  const promptWasSettled = (
    request: Pick<NotificationDispatchRequest, 'structuredOrigin' | 'executionHost'>
  ): boolean => {
    const origin = request.structuredOrigin
    if (!isStructuredAttentionOrigin(origin) || origin.cause.kind !== 'prompt') {
      return false
    }
    const state = settledBySession.get(
      sessionKey(origin.scope, origin.sessionId, request.executionHost)
    )
    return (
      state !== undefined &&
      state.journalCursor?.epoch === origin.journalCursor.epoch &&
      structuredPromptWasSettled(origin, request.executionHost, state)
    )
  }
  return {
    settleStructuredPrompts: (
      scope: unknown,
      sessionId: unknown,
      executionHost?: NotificationDispatchRequest['executionHost'],
      journalCursor?: unknown
    ): Promise<void> => {
      if (!isAgentSessionExecutionLocation(scope) || typeof sessionId !== 'string' || !sessionId) {
        return Promise.resolve()
      }
      const state: StructuredAttentionState = {
        scope,
        sessionId,
        pendingPromptIds: [],
        ...(executionHost !== undefined ? { executionHost } : {}),
        ...(isAttentionCursor(journalCursor) ? { journalCursor } : {})
      }
      recordSettledSession(state)
      dismissMatching((request) =>
        structuredPromptWasSettled(request.structuredOrigin, request.executionHost, state)
      )
      return Promise.resolve()
    },
    wasAddressed: (
      request: NotificationDispatchRequest,
      normalized: NotificationDispatchRequest
    ): boolean =>
      promptWasSettled(request) ||
      (!normalized.viewedPrompt &&
        readFrontiers.covers({ ...normalized, origin: normalized.structuredOrigin })),
    recordAcknowledgement: (
      acknowledgement: NotificationAttentionAcknowledgement,
      executionHost?: NotificationDispatchRequest['executionHost']
    ): void => readFrontiers.accept(acknowledgement, executionHost),
    recordDismissReads: (reads: readonly StructuredNotificationRead[]): void => {
      for (const read of reads) {
        if (isStructuredAttentionRead(read)) {
          readFrontiers.accept({ reads: [read] }, read.executionHost)
        }
      }
    },
    structuredChatClosed: (paneKey: string): Promise<void> => {
      if (typeof paneKey === 'string' && paneKey) {
        dismissMatching((request) => request.paneKey === paneKey && request.viewedPrompt === true)
      }
      return Promise.resolve()
    }
  }
}
