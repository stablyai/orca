// @vitest-environment happy-dom

import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { chatPaneKey } from '../../../../../shared/agent-session/view/chat-pane-address'
import type { NotificationDispatchRequest } from '../../../../../shared/notifications/notification-settings-types'
import { createNotificationsApi } from './web-notifications-api'

class StubNotification {
  static permission: NotificationPermission = 'granted'
  static instances: StubNotification[] = []

  readonly title: string
  readonly options: NotificationOptions
  close = vi.fn()
  onclick: (() => void) | null = null
  onclose: (() => void) | null = null
  onerror: (() => void) | null = null
  onshow: (() => void) | null = null

  constructor(title: string, options: NotificationOptions = {}) {
    this.title = title
    this.options = options
    StubNotification.instances.push(this)
  }
}

let originalSecureContext: PropertyDescriptor | undefined

beforeEach(() => {
  window.localStorage.clear()
  StubNotification.permission = 'granted'
  StubNotification.instances = []
  vi.stubGlobal('Notification', StubNotification)
  originalSecureContext = Object.getOwnPropertyDescriptor(window, 'isSecureContext')
  Object.defineProperty(window, 'isSecureContext', { configurable: true, value: true })
})

afterEach(() => {
  vi.unstubAllGlobals()
  if (originalSecureContext) {
    Object.defineProperty(window, 'isSecureContext', originalSecureContext)
  } else {
    Reflect.deleteProperty(window, 'isSecureContext')
  }
})

it('retains scoped reads that arrive before a structured completion dispatch', async () => {
  const api = createNotificationsApi()
  const scope = {
    executionHostId: 'local' as const,
    wslDistro: null,
    workspaceId: 'ws-read',
    workspaceKind: 'folder' as const
  }
  const otherScope = { ...scope, workspaceId: 'ws-read-other' }
  const sessionId = 's1'
  const completion = (
    requestId: string,
    options: {
      cursor?: { epoch: string; sequence: number }
      scope?: typeof scope
      executionHost?: NotificationDispatchRequest['executionHost']
    } = {}
  ) =>
    api.dispatch({
      source: 'agent-task-complete',
      surface: 'agent-session',
      notificationId: requestId,
      attentionKey: requestId,
      worktreeId: 'ws-read',
      paneKey: chatPaneKey(sessionId),
      agentState: 'done',
      ...(options.executionHost ? { executionHost: options.executionHost } : {}),
      structuredOrigin: {
        scope: options.scope ?? scope,
        sessionId,
        cause: { kind: 'completion', requestId },
        journalCursor: options.cursor ?? { epoch: 'e1', sequence: 5 }
      }
    })

  await expect(
    api.acknowledgeAttention(
      { reads: [{ sessionId, scope, observedCursor: { epoch: 'e1', sequence: 8 } }] },
      'runtime:env-1'
    )
  ).resolves.toEqual({ dismissed: 0 })
  await expect(completion('turn-read', { executionHost: 'runtime:env-1' })).resolves.toEqual({
    delivered: false,
    reason: 'already-read'
  })
  expect(StubNotification.instances).toHaveLength(0)

  await expect(completion('turn-other-host', { executionHost: 'runtime:env-2' })).resolves.toEqual({
    delivered: true
  })
  await expect(
    completion('turn-other-scope', {
      executionHost: 'runtime:env-1',
      scope: otherScope
    })
  ).resolves.toEqual({ delivered: true })
  await expect(
    completion('turn-other-epoch', {
      executionHost: 'runtime:env-1',
      cursor: { epoch: 'e2', sequence: 1 }
    })
  ).resolves.toEqual({ delivered: true })
  await expect(
    completion('turn-later', {
      executionHost: 'runtime:env-1',
      cursor: { epoch: 'e1', sequence: 9 }
    })
  ).resolves.toEqual({ delivered: true })

  const paneKey2 = chatPaneKey('s2')
  await expect(
    api.dismiss(
      [],
      [paneKey2],
      [
        {
          paneKey: paneKey2,
          sessionId: 's2',
          scope,
          observedCursor: { epoch: 'e1', sequence: 3 }
        }
      ]
    )
  ).resolves.toEqual({ dismissed: 0 })
  await expect(
    api.dispatch({
      source: 'agent-task-complete',
      surface: 'agent-session',
      notificationId: 'turn-dismissed',
      attentionKey: 'turn-dismissed',
      worktreeId: 'ws-read',
      paneKey: paneKey2,
      agentState: 'done',
      structuredOrigin: {
        scope,
        sessionId: 's2',
        cause: { kind: 'completion', requestId: 'turn-dismissed' },
        journalCursor: { epoch: 'e1', sequence: 2 }
      }
    })
  ).resolves.toEqual({ delivered: false, reason: 'already-read' })
})
