import { sha256 } from '@noble/hashes/sha256'
import { bytesToHex } from '@noble/hashes/utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const storage = new Map<string, string>()
const presented: { request: { identifier: string; content: { data: Record<string, unknown> } } }[] =
  []
const dismissedIdentifiers: string[] = []

vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: vi.fn(async (key: string) => storage.get(key) ?? null),
    setItem: vi.fn(async (key: string, value: string) => {
      storage.set(key, value)
    })
  }
}))

vi.mock('expo-notifications', () => ({
  getPresentedNotificationsAsync: vi.fn(async () => presented),
  dismissNotificationAsync: vi.fn(async (identifier: string) => {
    dismissedIdentifiers.push(identifier)
  })
}))

vi.mock('./native-push-dismissal', () => ({
  nativePushDismissal: null
}))

import { dismissPresentedPushNotification } from './push-tray-dismissal'
import { wasPushDismissed } from './push-dismissal-watermarks'

describe('dismissPresentedPushNotification', () => {
  beforeEach(() => {
    storage.clear()
    presented.length = 0
    dismissedIdentifiers.length = 0
  })

  it('dismisses redacted tray notifications and records watermarks when given a raw socket id', async () => {
    const rawId = 'agent:repo-1%3A%3A%2FUsers%2Falice%2Fsecret-repo:pane-1:1767225600000'
    const redactedId = `redacted:${bytesToHex(sha256(rawId))}`
    presented.push(
      {
        request: {
          identifier: 'tray-redacted',
          content: {
            data: {
              hostFingerprint: 'host-fp-1',
              notificationId: redactedId,
              notificationEpoch: 'epoch-1',
              notificationSeq: 4
            }
          }
        }
      },
      {
        request: {
          identifier: 'tray-unrelated',
          content: {
            data: {
              hostFingerprint: 'host-fp-1',
              notificationId: `redacted:${bytesToHex(sha256('other-id'))}`,
              notificationEpoch: 'epoch-1',
              notificationSeq: 4
            }
          }
        }
      }
    )

    // Pass a full delivery target containing raw `notificationId`, matching `push-socket-dismissal.ts`.
    const target = { notificationId: rawId, notificationEpoch: 'epoch-1', notificationSeq: 5 }
    await dismissPresentedPushNotification(target.notificationId, 'host-fp-1', target)

    expect(dismissedIdentifiers).toEqual(['tray-redacted'])
    await expect(
      wasPushDismissed({
        hostFingerprint: 'host-fp-1',
        notificationId: redactedId,
        notificationEpoch: 'epoch-1',
        notificationSeq: 4
      })
    ).resolves.toBe(true)
    await expect(
      wasPushDismissed({
        hostFingerprint: 'host-fp-1',
        notificationId: rawId,
        notificationEpoch: 'epoch-1',
        notificationSeq: 4
      })
    ).resolves.toBe(true)
  })

  it('dismisses a full-content alert when its host has since switched to redacted', async () => {
    const fence = { notificationEpoch: 'epoch-1', notificationSeq: 2 }
    presented.push({
      request: {
        identifier: 'full-alert',
        content: {
          data: {
            hostFingerprint: 'host-fp-1',
            notificationId: 'agent:raw-id',
            ...fence
          }
        }
      }
    })
    await dismissPresentedPushNotification(
      `redacted:${bytesToHex(sha256('agent:raw-id'))}`,
      'host-fp-1',
      fence
    )
    expect(dismissedIdentifiers).toEqual(['full-alert'])
  })

  it('dismisses redacted tray notifications directly when given a redacted gateway id', async () => {
    const redactedId = `redacted:${bytesToHex(sha256('agent:raw-id'))}`
    presented.push({
      request: {
        identifier: 'tray-redacted-direct',
        content: {
          data: {
            hostFingerprint: 'host-fp-1',
            notificationId: redactedId,
            notificationEpoch: 'epoch-1',
            notificationSeq: 2
          }
        }
      }
    })

    await dismissPresentedPushNotification(redactedId, 'host-fp-1', {
      notificationEpoch: 'epoch-1',
      notificationSeq: 2
    })

    expect(dismissedIdentifiers).toEqual(['tray-redacted-direct'])
  })
})
