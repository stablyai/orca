import type { Notification } from 'electron'
import { expect, it, vi } from 'vitest'
import { getDefaultNotificationSettings } from '../../shared/notifications/notification-settings-defaults'
import type { NotificationDispatchRequest } from '../../shared/notifications/notification-settings-types'
import {
  getHiddenExecutionHostIdSet,
  isExecutionHostHidden
} from '../../shared/execution-host/hidden-remote-hosts'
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
    isAppFocused: () => true,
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

it('silences notifications, tray attention, and mobile fanout for hidden remote hosts', () => {
  const setTrayAttention = vi.fn()
  const deliverNative = vi.fn(() => ({ delivered: true }) as const)
  const dispatchMobileNotification = vi.fn()
  const hidden = getHiddenExecutionHostIdSet({ hiddenExecutionHostIds: ['runtime:env-prod'] })
  const service = createNotificationDeliveryService({
    readNotificationSettings: () => getDefaultNotificationSettings(),
    isHostHidden: (dispatched) =>
      isExecutionHostHidden(dispatched.executionHost, hidden) ||
      isExecutionHostHidden(dispatched.workspaceExecutionHostId, hidden) ||
      isExecutionHostHidden(dispatched.notificationSourceId, hidden),
    findActiveWindow: () => null,
    isWindowVisible: () => false,
    isAppFocused: () => false,
    setTrayAttention,
    isNotificationSupported: () => true,
    dispatchMobileNotification,
    readAuthorizationStatus: async () => 'authorized',
    recordDeliveryOutcome: () => {},
    deliverNative,
    platform: 'linux',
    now: () => 100
  })

  expect(
    service.dispatch({
      source: 'agent-task-complete',
      agentState: 'done',
      executionHost: 'runtime:env-prod',
      workspaceExecutionHostId: 'runtime:env-prod',
      notificationSourceId: 'runtime:env-prod',
      worktreeId: 'repo-remote::/srv/wt'
    })
  ).toEqual({ delivered: false, reason: 'host-muted' })
  expect(setTrayAttention).not.toHaveBeenCalled()
  expect(dispatchMobileNotification).not.toHaveBeenCalled()
  expect(deliverNative).not.toHaveBeenCalled()

  expect(
    service.dispatch({
      source: 'agent-task-complete',
      agentState: 'done',
      workspaceExecutionHostId: 'local',
      notificationSourceId: 'local',
      worktreeId: 'repo-local::/tmp/wt'
    })
  ).toEqual({ delivered: true })
  expect(setTrayAttention).toHaveBeenCalledWith(true)
  expect(deliverNative).toHaveBeenCalledOnce()
})

it('suppresses macOS native delivery if the host becomes hidden while awaiting authorization', async () => {
  let hostHidden = false
  let resolveAuth: (status: 'authorized') => void = () => {}
  const deliverNative = vi.fn(() => ({ delivered: true }) as const)
  const recordDeliveryOutcome = vi.fn()
  const service = createNotificationDeliveryService({
    readNotificationSettings: () => getDefaultNotificationSettings(),
    isHostHidden: () => hostHidden,
    findActiveWindow: () => null,
    isWindowVisible: () => false,
    isAppFocused: () => false,
    setTrayAttention: () => {},
    isNotificationSupported: () => true,
    dispatchMobileNotification: () => {},
    readAuthorizationStatus: () =>
      new Promise((resolve) => {
        resolveAuth = resolve
      }),
    recordDeliveryOutcome,
    deliverNative,
    platform: 'darwin',
    now: () => 200
  })

  const pendingDelivery = service.dispatch({
    source: 'agent-task-complete',
    agentState: 'done',
    executionHost: 'runtime:env-prod',
    workspaceExecutionHostId: 'runtime:env-prod',
    notificationSourceId: 'runtime:env-prod',
    worktreeId: 'repo-remote::/srv/wt'
  })

  hostHidden = true
  resolveAuth('authorized')

  await expect(pendingDelivery).resolves.toEqual({ delivered: false, reason: 'host-muted' })
  expect(deliverNative).not.toHaveBeenCalled()
  expect(recordDeliveryOutcome).not.toHaveBeenCalled()
})

it('suppresses queued native delivery if shouldShow returns false before show()', async () => {
  const { showDesktopNotification } = await import('./desktop-notification')
  let hidden = false
  const show = vi.fn()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double implements every Notification method invoked by showDesktopNotification.
  const notification = {
    show,
    once: vi.fn(),
    removeListener: vi.fn(),
    emit: vi.fn()
  } as unknown as Notification

  const prevPlatform = process.platform
  Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true })
  try {
    hidden = true
    expect(showDesktopNotification(notification, undefined, () => !hidden)).toBe(false)
    expect(show).not.toHaveBeenCalled()
    hidden = false
    expect(showDesktopNotification(notification, undefined, () => !hidden)).toBe(true)
    expect(show).toHaveBeenCalledOnce()
  } finally {
    Object.defineProperty(process, 'platform', { value: prevPlatform, configurable: true })
  }
})
