import { expect, it } from 'vitest'
import { createAnnouncedNotificationRegistry } from './announced-notification-registry'

// #55144: with focus suppression off, a prompt the user is viewing keeps its banner until answered.
it('keeps a viewed prompt banner through views of its chat until it is marked read or answered', () => {
  const scope = {
    executionHostId: 'local',
    wslDistro: null,
    workspaceId: 'ws',
    workspaceKind: 'folder'
  } as const
  const origin = {
    scope,
    sessionId: 's1',
    cause: { kind: 'prompt', promptId: 'p1' },
    journalCursor: { epoch: 'e1', sequence: 5 }
  } as const
  const view = {
    paneKey: 'chat:s1',
    sessionId: 's1',
    scope,
    observedCursor: { epoch: 'e1', sequence: 9 }
  }
  const registry = createAnnouncedNotificationRegistry()

  const reservation = registry.reserveNative('chat:s1', 'prompt:p1', origin, { viewedPrompt: true })
  expect(registry.take('chat:s1', view)).toEqual([])
  expect(registry.takeAcknowledged({ reads: [view] })).toEqual([])
  expect(reservation.isCurrent()).toBe(true)
  registry.record('chat:s1', 'prompt:p1', origin, { viewedPrompt: true })
  reservation.release()

  expect(registry.takeSettledPrompts({ scope, sessionId: 's1', pendingPromptIds: ['p1'] })).toEqual(
    []
  )
  expect(
    registry.take('chat:s1', { ...view, intent: 'explicit' }).map((entry) => entry.id)
  ).toEqual(['prompt:p1'])

  registry.record('chat:s1', 'prompt:p1', origin, { viewedPrompt: true })
  expect(
    registry
      .takeSettledPrompts({ scope, sessionId: 's1', pendingPromptIds: [] })
      .map((entry) => entry.id)
  ).toEqual(['prompt:p1'])
})
