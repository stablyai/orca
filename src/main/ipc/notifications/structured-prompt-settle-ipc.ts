import { ipcMain } from 'electron'
import type { NotificationDispatchRequest } from '#shared/notifications/notification-settings-types'
import type { NotificationPhone } from '../../backend/backend-notifications'
import { isAttentionCursor } from '#shared/agent-session/view/agent-session-attention'
import { isAgentSessionExecutionLocation } from '#shared/agent-session/lifecycle/agent-session-record'

export function registerStructuredPromptSettleHandlers(
  runtime: Pick<NotificationPhone, 'reconcileStructuredPromptAttention'> | undefined,
  retireViewedPrompts: (paneKey: string) => void
): void {
  // A cleared remote prompt must also retire alerts forwarded to this desktop's phones.
  ipcMain.removeHandler('notifications:settleStructuredPrompts')
  ipcMain.handle(
    'notifications:settleStructuredPrompts',
    (
      _event,
      scope: unknown,
      sessionId: unknown,
      executionHost?: NotificationDispatchRequest['executionHost'],
      journalCursor?: unknown
    ): void => {
      if (isAgentSessionExecutionLocation(scope) && typeof sessionId === 'string' && sessionId) {
        runtime?.reconcileStructuredPromptAttention({
          scope,
          sessionId,
          pendingPromptIds: [],
          ...(isAttentionCursor(journalCursor) ? { journalCursor } : {}),
          executionHost
        })
      }
    }
  )
  ipcMain.removeHandler('notifications:structuredChatClosed')
  ipcMain.handle('notifications:structuredChatClosed', (_event, paneKey: unknown): void => {
    if (typeof paneKey === 'string' && paneKey) {
      retireViewedPrompts(paneKey)
    }
  })
}
