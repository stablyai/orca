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

// Wired as main wires the real registry: a remote chat this desktop also relays to phones.
function displayedCompletionDelivery(limits?: { maxIdsPerSubject: number }) {
  const announced = createAnnouncedNotificationRegistry(limits)
  const authorizations: ((status: 'authorized' | 'denied') => void)[] = []
  let enabled = true
  let now = 1
  let delivered = 0
  const service = createNotificationDeliveryService({
    readNotificationSettings: () => ({
      ...getDefaultNotificationSettings(),
      notifyViewedConversationCompletion: enabled
    }),
    findActiveWindow: () => null,
    isWindowVisible: () => true,
    setTrayAttention: () => {},
    isNotificationSupported: () => true,
    dispatchMobileNotification: () => {},
    readAuthorizationStatus: () => new Promise((resolve) => authorizations.push(resolve)),
    recordDeliveryOutcome: () => {},
    deliverNative: () => {
      delivered += 1
      return { delivered: true }
    },
    platform: 'darwin',
    now: () => now,
    wasRead: announced.wasRead,
    isDesktopDuplicate: announced.isDesktopDuplicate,
    reserveNative: (dispatched) =>
      announced.reserveNative(
        dispatched.paneKey!,
        dispatched.notificationId!,
        dispatched.structuredOrigin,
        dispatched
      ),
    recordAnnounced: (dispatched, channel) => {
      if (dispatched.viewedPrompt || !announced.wasRead(dispatched)) {
        announced.record(
          dispatched.paneKey!,
          dispatched.notificationId!,
          dispatched.structuredOrigin,
          dispatched,
          channel
        )
      }
    }
  })
  const completion = (requestId: string, sequence: number): NotificationDispatchRequest => ({
    source: 'agent-task-complete',
    surface: 'agent-session',
    agentState: 'done',
    notificationId: `turn:${requestId}`,
    attentionKey: `turn:${requestId}`,
    executionHost: 'runtime:h1',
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
  const read = (sequence: number, intent?: 'explicit') => ({
    ...view,
    observedCursor: { epoch: 'e1', sequence },
    executionHost: 'runtime:h1' as const,
    ...(intent ? { intent } : {})
  })
  return {
    announced,
    service,
    completion,
    read,
    authorize: (index: number, status: 'authorized' | 'denied' = 'authorized') =>
      authorizations[index](status),
    disable: () => {
      enabled = false
    },
    delivered: () => delivered,
    at: (time: number) => {
      now = time
    }
  }
}

it('keeps a displayed completion through views during the permission wait; only a mark-read cancels it', async () => {
  const { announced, service, completion, read, authorize, delivered, disable } =
    displayedCompletionDelivery()

  const viewed = service.dispatch(completion('r1', 10))
  announced.take('chat:s1', read(10))
  announced.takeAcknowledged({ reads: [read(10)] }, 'runtime:h1')
  authorize(0)
  expect(await viewed).toEqual({ delivered: true })

  const marked = service.dispatch(completion('r2', 11))
  announced.take('chat:s1', read(11, 'explicit'))
  authorize(1)
  expect(await marked).toEqual({ delivered: false, reason: 'already-read' })

  // Opting out during the wait lets that view cancel it.
  const optedOut = service.dispatch(completion('r3', 12))
  announced.take('chat:s1', read(12))
  disable()
  authorize(2)
  expect(await optedOut).toEqual({ delivered: false, reason: 'already-read' })

  // With the option off, a view cancels it as before.
  const unmarked = service.dispatch(completion('r4', 13))
  announced.take('chat:s1', read(13))
  authorize(3)
  expect(await unmarked).toEqual({ delivered: false, reason: 'already-read' })
  expect(delivered()).toBe(1)
})

it('lets a completion that never got its banner ring on a later retry', async () => {
  const { service, completion, authorize, delivered, at } = displayedCompletionDelivery({
    maxIdsPerSubject: 1
  })

  // The next completion evicts the first one's reservation during the permission wait.
  const evicted = service.dispatch(completion('r1', 10))
  const next = service.dispatch(completion('r2', 11))
  authorize(0)
  authorize(1)
  expect(await evicted).toEqual({ delivered: false, reason: 'already-read' })
  expect(await next).toEqual({ delivered: true })

  at(6_002)
  const retried = service.dispatch(completion('r1', 10))
  authorize(2, 'denied')
  expect(await retried).toEqual({ delivered: false, reason: 'blocked-by-system' })
  at(12_003)
  const allowed = service.dispatch(completion('r1', 10))
  authorize(3)
  expect(await allowed).toEqual({ delivered: true })
  expect(delivered()).toBe(2)
})

it('rings a displayed completion once however late another window sends it', async () => {
  const { service, completion, authorize, delivered, at, disable } = displayedCompletionDelivery()
  const { displayedCompletion: _, ...undisplayed } = completion('r1', 10)

  const first = service.dispatch(completion('r1', 10))
  at(6_002)
  expect(service.dispatch(completion('r1', 10))).toEqual({ delivered: false, reason: 'cooldown' })
  authorize(0)
  expect(await first).toEqual({ delivered: true })
  at(12_003)
  expect(service.dispatch(completion('r1', 10))).toEqual({ delivered: false, reason: 'cooldown' })
  expect(service.dispatch(undisplayed)).toEqual({ delivered: false, reason: 'cooldown' })
  expect(delivered()).toBe(1)

  // Opting out drops the per-id veto; only the burst cooldown remains.
  disable()
  at(18_004)
  const afterOptOut = service.dispatch(undisplayed)
  authorize(1)
  expect(await afterOptOut).toEqual({ delivered: true })
})
