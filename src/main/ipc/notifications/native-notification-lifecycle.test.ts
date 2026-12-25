import { EventEmitter } from 'node:events'
import type { Notification } from 'electron'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  activeNotifications,
  retainNotificationUntilRelease
} from './native-notification-lifecycle'

class FakeNotification extends EventEmitter {
  closed = false

  close(): void {
    this.closed = true
  }
}

function asNotification(notification: FakeNotification): Notification {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: retainNotificationUntilRelease only uses EventEmitter methods and close() on Notification.
  return notification as unknown as Notification
}

const originalPlatform = process.platform
const cleanups: (() => void)[] = []

function retain(onRelease?: () => void): { notification: FakeNotification; release: () => void } {
  const notification = new FakeNotification()
  const release = retainNotificationUntilRelease(asNotification(notification), onRelease)
  cleanups.push(release)
  return { notification, release }
}

afterEach(() => {
  for (const release of cleanups.splice(0)) {
    release()
  }
  Object.defineProperty(process, 'platform', { configurable: true, value: originalPlatform })
  vi.useRealTimers()
})

describe('retainNotificationUntilRelease on macOS', () => {
  it('keeps a notification retained past 5 minutes until closed or released', () => {
    Object.defineProperty(process, 'platform', { configurable: true, value: 'darwin' })
    vi.useFakeTimers()

    let released = 0
    const { notification } = retain(() => {
      released += 1
    })

    vi.advanceTimersByTime(3 * 60 * 60 * 1000)
    expect(released).toBe(0)
    expect(activeNotifications.has(asNotification(notification))).toBe(true)

    notification.emit('close')
    expect(released).toBe(1)
    expect(activeNotifications.has(asNotification(notification))).toBe(false)
  })

  it('closes and releases the oldest notification once retained history exceeds 256', () => {
    Object.defineProperty(process, 'platform', { configurable: true, value: 'darwin' })

    const releasedIndices: number[] = []
    const notifications: FakeNotification[] = []

    for (let i = 0; i < 257; i += 1) {
      const { notification } = retain(() => {
        releasedIndices.push(i)
      })
      notifications.push(notification)
    }

    expect(notifications[0]?.closed).toBe(true)
    expect(notifications[1]?.closed).toBe(false)
    expect(releasedIndices).toEqual([0])
    expect(activeNotifications.size).toBe(256)
  })
})
