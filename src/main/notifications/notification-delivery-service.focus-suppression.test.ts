// "Suppress when focused" hides an alert only behind a window the user can see. Windows can keep
// reporting a minimized window as focused, which used to swallow every alert after a minimize.
import type { BrowserWindow } from 'electron'
import { expect, it, vi } from 'vitest'
import { getDefaultNotificationSettings } from '../../shared/notifications/notification-settings-defaults'
import type { NotificationDispatchRequest } from '../../shared/notifications/notification-settings-types'
import { createNotificationDeliveryService } from './notification-delivery-service'

const request: NotificationDispatchRequest = {
  source: 'agent-task-complete',
  agentState: 'done',
  notificationId: 'agent:ws:tab-1%3A1:1',
  paneKey: 'tab-1:1',
  worktreeId: 'ws',
  isActiveWorktree: true
}

function deliveryTo(window: { visible: boolean; minimized: boolean; focused: boolean }) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the service reads isFocused alone; visibility goes through isWindowVisible.
  const browserWindow = { isFocused: () => window.focused } as unknown as BrowserWindow
  const deliverNative = vi.fn(() => ({ delivered: true }) as const)
  const service = createNotificationDeliveryService({
    readNotificationSettings: () => ({
      ...getDefaultNotificationSettings(),
      suppressWhenFocused: true
    }),
    findActiveWindow: () => browserWindow,
    // Main's rule (isMainWindowVisible): shown and not minimized.
    isWindowVisible: (target) => target === browserWindow && window.visible && !window.minimized,
    setTrayAttention: () => {},
    isNotificationSupported: () => true,
    dispatchMobileNotification: () => {},
    readAuthorizationStatus: async () => 'authorized',
    recordDeliveryOutcome: () => {},
    readLastDeliveryOutcome: () => null,
    requestDockAttention: () => {},
    deliverNative,
    platform: 'win32',
    now: () => 1
  })
  return { result: service.dispatch(request), deliverNative }
}

it('alerts from a minimized window that still reports focus', () => {
  const { result, deliverNative } = deliveryTo({ visible: true, minimized: true, focused: true })
  expect(result).toEqual({ delivered: true })
  expect(deliverNative).toHaveBeenCalledOnce()
})

it('alerts from a hidden window that still reports focus', () => {
  const { result } = deliveryTo({ visible: false, minimized: false, focused: true })
  expect(result).toEqual({ delivered: true })
})

it('suppresses behind a shown, focused window', () => {
  const { result, deliverNative } = deliveryTo({ visible: true, minimized: false, focused: true })
  expect(result).toEqual({ delivered: false, reason: 'suppressed-focus' })
  expect(deliverNative).not.toHaveBeenCalled()
})

it('alerts behind a shown window without focus', () => {
  const { result } = deliveryTo({ visible: true, minimized: false, focused: false })
  expect(result).toEqual({ delivered: true })
})
