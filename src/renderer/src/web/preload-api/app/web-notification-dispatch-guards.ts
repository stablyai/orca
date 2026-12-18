import type {
  NotificationDispatchRequest,
  NotificationSettings
} from '../../../../../shared/notifications/notification-settings-types'
import { isQuietBotResult } from '../../../../../shared/bot-quiet-result'
import { getDefaultNotificationSettings } from '../../../../../shared/notifications/notification-settings-defaults'
import { SETTINGS_STORAGE_KEY, readJson } from '../web-storage'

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
  return isActiveWorktree === undefined || typeof isActiveWorktree === 'boolean'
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
