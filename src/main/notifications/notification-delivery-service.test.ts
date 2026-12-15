import { expect, it, vi } from 'vitest'
import { getDefaultNotificationSettings } from '../../shared/notifications/notification-settings-defaults'
import type { NotificationDispatchRequest } from '../../shared/notifications/notification-settings-types'
import { createAnnouncedNotificationRegistry } from './announced-notification-registry'
import { createNotificationDeliveryService } from './notification-delivery-service'

const scope = {
  executionHostId: 'local',
  wslDistro: null,
  workspaceId: 'ws',
  workspaceKind: 'folder'
} as const
const request: NotificationDispatchRequest = {
  source: 'agent-task-complete',
  agentState: 'blocked',
  notificationId: 'prompt:p1',
  paneKey: 'chat:s1',
  worktreeId: 'ws',
  isActiveWorktree: true,
  viewedPrompt: true,
  structuredOrigin: {
    scope,
    sessionId: 's1',
    cause: { kind: 'prompt', promptId: 'p1' },
    journalCursor: { epoch: 'e1', sequence: 5 }
  }
}
const view = {
  paneKey: 'chat:s1',
  sessionId: 's1',
  scope,
  observedCursor: { epoch: 'e1', sequence: 9 }
}

// #55144: the user's view read already covers the prompt raised in the active workspace.
function viewedPromptDelivery(suppressWhenFocused: boolean) {
  const announced = createAnnouncedNotificationRegistry()
  announced.take('chat:s1', view)
  const deliverNative = vi.fn(() => ({ delivered: true }) as const)
  const dispatchMobileNotification = vi.fn()
  const service = createNotificationDeliveryService({
    readNotificationSettings: () => ({ ...getDefaultNotificationSettings(), suppressWhenFocused }),
    findActiveWindow: () => null,
    isWindowVisible: () => true,
    setTrayAttention: () => {},
    isNotificationSupported: () => true,
    dispatchMobileNotification,
    readAuthorizationStatus: async () => 'authorized',
    recordDeliveryOutcome: () => {},
    deliverNative,
    platform: 'linux',
    now: () => 1,
    wasRead: announced.wasRead,
    promptWasSettled: announced.promptWasSettled,
    reserveNative: (dispatched) =>
      announced.reserveNative('chat:s1', 'prompt:p1', dispatched.structuredOrigin, dispatched),
    recordAnnounced: (dispatched) => {
      if (dispatched.viewedPrompt || !announced.wasRead(dispatched)) {
        announced.record('chat:s1', 'prompt:p1', dispatched.structuredOrigin, dispatched)
      }
    }
  })
  return { announced, service, deliverNative, dispatchMobileNotification }
}

it('alerts this desktop, not phones, on a viewed prompt when focus suppression is off', () => {
  const { announced, service, deliverNative, dispatchMobileNotification } =
    viewedPromptDelivery(false)
  expect(service.dispatch(request)).toEqual({ delivered: true })
  expect(deliverNative).toHaveBeenCalledOnce()
  expect(dispatchMobileNotification).not.toHaveBeenCalled()
  // The next view of the chat leaves the banner up.
  expect(announced.take('chat:s1', view)).toEqual([])
})

it('treats a viewed prompt as read when focus suppression is on', () => {
  const { service, deliverNative } = viewedPromptDelivery(true)
  expect(service.dispatch(request)).toEqual({ delivered: false, reason: 'already-read' })
  expect(deliverNative).not.toHaveBeenCalled()
})

it('keeps no banner for a prompt answered before its dispatch arrived', () => {
  const { announced, service, deliverNative } = viewedPromptDelivery(false)
  announced.takeSettledPrompts({
    scope,
    sessionId: 's1',
    pendingPromptIds: [],
    journalCursor: { epoch: 'e1', sequence: 7 }
  })
  expect(service.dispatch(request)).toEqual({ delivered: false, reason: 'already-read' })
  expect(deliverNative).not.toHaveBeenCalled()
  expect(announced.hasAnnouncement(request)).toBe(false)
})

it('lets a view during the permission check keep a displayed completion, but not a mark-read', async () => {
  const announced = createAnnouncedNotificationRegistry()
  const authorizations: ((status: 'authorized') => void)[] = []
  const service = createNotificationDeliveryService({
    readNotificationSettings: () => ({
      ...getDefaultNotificationSettings(),
      notifyViewedConversationCompletion: true
    }),
    findActiveWindow: () => null,
    isWindowVisible: () => true,
    setTrayAttention: () => {},
    isNotificationSupported: () => true,
    dispatchMobileNotification: null,
    readAuthorizationStatus: () => new Promise((resolve) => authorizations.push(resolve)),
    recordDeliveryOutcome: () => {},
    deliverNative: () => ({ delivered: true }),
    platform: 'darwin',
    now: () => 1,
    wasRead: announced.wasRead,
    hasAnnouncement: ({ notificationId }) =>
      notificationId !== undefined && announced.hasAnnouncement({ notificationId }),
    reserveNative: (dispatched) =>
      announced.reserveNative(
        'chat:s1',
        dispatched.notificationId!,
        dispatched.structuredOrigin,
        dispatched
      ),
    recordAnnounced: (dispatched) =>
      announced.record(
        'chat:s1',
        dispatched.notificationId!,
        dispatched.structuredOrigin,
        dispatched
      )
  })
  const completion = (requestId: string, sequence: number): NotificationDispatchRequest => ({
    source: 'agent-task-complete',
    surface: 'agent-session',
    agentState: 'done',
    notificationId: `turn:${requestId}`,
    attentionKey: `turn:${requestId}`,
    paneKey: 'chat:s1',
    worktreeId: 'ws',
    isActiveWorktree: true,
    displayedCompletion: true,
    structuredOrigin: {
      scope,
      sessionId: 's1',
      cause: { kind: 'completion', requestId },
      journalCursor: { epoch: 'e1', sequence }
    }
  })

  const viewed = service.dispatch(completion('r1', 10))
  announced.take('chat:s1', { ...view, observedCursor: { epoch: 'e1', sequence: 10 } })
  authorizations[0]('authorized')
  expect(await viewed).toEqual({ delivered: true })

  const marked = service.dispatch(completion('r2', 11))
  announced.take('chat:s1', {
    ...view,
    observedCursor: { epoch: 'e1', sequence: 11 },
    intent: 'explicit'
  })
  authorizations[1]('authorized')
  expect(await marked).toEqual({ delivered: false, reason: 'already-read' })
})
