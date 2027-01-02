import type * as Notifications from 'expo-notifications'
import { beforeEach, expect, it, vi } from 'vitest'
import { dismissPresentedThreadPushNotifications } from './push-tray-dismissal'

type TrayState = {
  presented: Notifications.Notification[]
  dismissed: string[]
  storageWrites: number
}

// Guards against silent data loss (wiping pending prompts/access requests or newer unread alerts
// under Android sentTime-vs-postTime skew) and cross-host/thread over-pruning on notification tap.
const tray = vi.hoisted((): TrayState => ({ presented: [], dismissed: [], storageWrites: 0 }))

vi.mock('expo-notifications', () => ({
  async getPresentedNotificationsAsync() {
    return tray.presented
  },
  async dismissNotificationAsync(identifier: string) {
    tray.dismissed.push(identifier)
  }
}))
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    async getItem() {
      return null
    },
    async setItem() {
      tray.storageWrites += 1
    }
  }
}))

const PANE_KEY = 'tab-1:11111111-1111-4111-8111-111111111111'
const MIRRORED_PANE_KEY = 'web-terminal-tab-1%3A%3Aleaf-a:11111111-1111-4111-8111-111111111111'
const OTHER_PANE_KEY = 'tab-2:22222222-2222-4222-8222-222222222222'

function alertPush(
  identifier: string,
  date: number,
  overrides: Record<string, unknown> = {},
  ios = false
): Notifications.Notification {
  const payload: Record<string, unknown> = {
    kind: 'alert',
    hostFingerprint: 'host-a',
    paneKey: PANE_KEY,
    notificationEpoch: 'epoch-1',
    source: 'agent-task-complete',
    agentState: 'finished',
    ...overrides
  }
  return {
    date,
    request: {
      identifier,
      content: {
        title: null,
        subtitle: null,
        body: null,
        ...(ios ? {} : { data: payload }),
        categoryIdentifier: null,
        sound: null,
        threadIdentifier: null
      },
      trigger: ios ? { type: 'push', payload: { orca: payload } } : { type: 'unknown' }
    }
  }
}

beforeEach(() => {
  tray.presented = []
  tray.dismissed = []
  tray.storageWrites = 0
})

it('clears older same-thread alerts without touching other threads or watermarks', async () => {
  tray.presented = [
    alertPush('older-fcm', 1000, { notificationSeq: '4' }),
    alertPush('older-apns-mirror', 1500, { paneKey: MIRRORED_PANE_KEY, notificationSeq: 5 }, true),
    alertPush('other-thread', 1000, { paneKey: OTHER_PANE_KEY, notificationSeq: '3' }),
    alertPush('other-host', 1000, { hostFingerprint: 'host-b', notificationSeq: '3' }),
    alertPush('other-exec-host', 1000, { executionHost: 'runtime:env-2', notificationSeq: '3' }),
    alertPush('redacted-no-pane', 1000, { paneKey: undefined, notificationSeq: '3' })
  ]

  await dismissPresentedThreadPushNotifications(
    alertPush('tapped-access', 2000, {
      notificationId: 'bot-access-request:req-1',
      notificationSeq: '6',
      source: 'plugin',
      agentState: undefined
    })
  )
  expect(tray.dismissed).toEqual([])

  await dismissPresentedThreadPushNotifications(
    alertPush('tapped-newest', 2000, { notificationSeq: '6' })
  )
  expect(tray.dismissed).toEqual(['older-fcm', 'older-apns-mirror'])
  expect(tray.storageWrites).toBe(0)
})

it('preserves pending needs-input prompts, questions, and access requests', async () => {
  tray.presented = [
    alertPush('older-finished', 1000, {
      notificationId: 'agent-attention:local%00%00ws-1:s1:turn:t1',
      notificationSeq: '4'
    }),
    alertPush('structured-prompt', 1100, {
      notificationId: 'agent-attention:local%00%00ws-1:s1:prompt:p1',
      notificationSeq: '5',
      agentState: 'needs-input'
    }),
    alertPush('terminal-needs-input', 1200, {
      notificationId: 'agent:ws-1:pane-1:1000',
      notificationSeq: '6',
      agentState: 'needs-input'
    }),
    alertPush('legacy-question', 1300, {
      notificationId: 'agent-attention:local%00%00ws-1:s1:question:q1',
      notificationSeq: '7',
      agentState: undefined
    }),
    alertPush('access-request', 1400, {
      notificationId: 'bot-access-request:req-7',
      notificationSeq: '8',
      source: 'plugin',
      agentState: undefined
    }),
    alertPush('remote-older-finished', 1000, {
      executionHost: 'runtime:env-1',
      notificationId: '["runtime:env-1","agent-attention:local%00%00ws-1:s1:turn:t2"]',
      notificationSeq: '4'
    }),
    alertPush('remote-wrapped-prompt', 1100, {
      executionHost: 'runtime:env-1',
      notificationId: '["runtime:env-1","agent-attention:local%00%00ws-1:s1:prompt:p2"]',
      notificationSeq: '5',
      agentState: 'needs-input'
    })
  ]

  await dismissPresentedThreadPushNotifications(
    alertPush('tapped-local', 2000, { notificationSeq: '9' })
  )
  expect(tray.dismissed).toEqual(['older-finished'])

  tray.dismissed = []
  await dismissPresentedThreadPushNotifications(
    alertPush('tapped-remote', 2000, { executionHost: 'runtime:env-1', notificationSeq: '9' })
  )
  expect(tray.dismissed).toEqual(['remote-older-finished'])
})

it('orders same-epoch alerts by seq under clock skew and falls back to date', async () => {
  tray.presented = [
    alertPush('delayed-older-same-epoch', 102_500, {
      notificationEpoch: 'epoch-2',
      notificationSeq: '9'
    }),
    alertPush('skewed-newer-same-epoch', 96_000, {
      notificationEpoch: 'epoch-2',
      notificationSeq: '11'
    }),
    alertPush('prior-epoch-older', 90_000, { notificationEpoch: 'epoch-1', notificationSeq: '99' }),
    alertPush('prior-epoch-newer', 105_000, { notificationEpoch: 'epoch-1', notificationSeq: '1' }),
    alertPush('prior-epoch-zero-date', 0, { notificationEpoch: 'epoch-1', notificationSeq: '1' })
  ]

  await dismissPresentedThreadPushNotifications(
    alertPush('tapped-middle', 100_000, { notificationEpoch: 'epoch-2', notificationSeq: '10' })
  )
  expect(tray.dismissed).toEqual(['delayed-older-same-epoch', 'prior-epoch-older'])
})
