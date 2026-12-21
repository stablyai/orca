import { expect, it } from 'vitest'
import { createAnnouncedNotificationRegistry } from './announced-notification-registry'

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

// #55144: with focus suppression off, a prompt the user is viewing keeps its banner until answered.
it('keeps a viewed prompt banner through views of its chat until it is marked read or answered', () => {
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
  // A settlement read before the prompt was raised knows nothing of it.
  const earlier = { epoch: 'e1', sequence: 4 }
  expect(
    registry.takeSettledPrompts({
      scope,
      sessionId: 's1',
      pendingPromptIds: [],
      journalCursor: earlier
    })
  ).toEqual([])
  expect(
    registry
      .takeSettledPrompts({ scope, sessionId: 's1', pendingPromptIds: [] })
      .map((entry) => entry.id)
  ).toEqual(['prompt:p1'])
})

it("retires a closed chat's kept prompt banners and nothing else", () => {
  const registry = createAnnouncedNotificationRegistry()
  const completion = {
    ...origin,
    cause: { kind: 'completion', requestId: 'r1' },
    journalCursor: { epoch: 'e1', sequence: 3 }
  } as const
  registry.record('chat:s1', 'turn:r1', completion)
  registry.record('chat:s1', 'prompt:p1', origin, { viewedPrompt: true })

  expect(registry.takeViewedPrompts('chat:s1').map((entry) => entry.id)).toEqual(['prompt:p1'])
  expect(registry.hasAnnouncement({ notificationId: 'turn:r1' })).toBe(true)
})

it('knows a prompt answered before its dispatch arrived, but not one raised after', () => {
  const registry = createAnnouncedNotificationRegistry()
  const dispatch = (journalCursor: { epoch: string; sequence: number }, promptId = 'p1') => ({
    source: 'agent-task-complete' as const,
    viewedPrompt: true as const,
    structuredOrigin: { ...origin, cause: { kind: 'prompt' as const, promptId }, journalCursor }
  })
  expect(registry.promptWasSettled(dispatch({ epoch: 'e1', sequence: 5 }))).toBe(false)

  registry.takeSettledPrompts({
    scope,
    sessionId: 's1',
    pendingPromptIds: ['p2'],
    journalCursor: { epoch: 'e1', sequence: 8 }
  })

  expect(registry.promptWasSettled(dispatch({ epoch: 'e1', sequence: 5 }))).toBe(true)
  expect(registry.promptWasSettled(dispatch({ epoch: 'e1', sequence: 6 }, 'p2'))).toBe(false)
  expect(registry.promptWasSettled(dispatch({ epoch: 'e1', sequence: 9 }, 'p3'))).toBe(false)
  // A state from another epoch may predate the prompt.
  expect(registry.promptWasSettled(dispatch({ epoch: 'e2', sequence: 1 }, 'p3'))).toBe(false)
  expect(
    registry.promptWasSettled({
      ...dispatch({ epoch: 'e1', sequence: 5 }),
      executionHost: 'runtime:remote'
    })
  ).toBe(false)
})

it('does not resurrect an answered prompt when an older journal snapshot arrives late', () => {
  const registry = createAnnouncedNotificationRegistry()
  const dispatch = {
    source: 'agent-task-complete',
    viewedPrompt: true,
    structuredOrigin: origin
  } as const
  const snapshot = (epoch: string, sequence: number, pendingPromptIds: string[]) =>
    registry.takeSettledPrompts({
      scope,
      sessionId: 's1',
      pendingPromptIds,
      journalCursor: { epoch, sequence }
    })

  snapshot('e1', 5, ['p1'])
  snapshot('e1', 8, [])
  snapshot('e1', 6, ['p1'])
  expect(registry.promptWasSettled(dispatch)).toBe(true)

  // A restarted journal may start at a lower sequence.
  snapshot('e2', 2, [])
  expect(registry.promptWasSettled(dispatch)).toBe(false)
  expect(
    registry.promptWasSettled({
      ...dispatch,
      structuredOrigin: { ...origin, journalCursor: { epoch: 'e2', sequence: 1 } }
    })
  ).toBe(true)
})

it("settles only the settling session's kept banners, and forgets those already gone", () => {
  const registry = createAnnouncedNotificationRegistry({ maxSubjects: 2, maxIdsPerSubject: 1 })
  const settled = (sessionId: string) =>
    registry.takeSettledPrompts({ scope, sessionId, pendingPromptIds: [] }).map((entry) => entry.id)
  registry.record('chat:s1', 'prompt:p1', origin, { viewedPrompt: true })
  registry.record('chat:s2', 'prompt:p2', { ...origin, sessionId: 's2' }, { viewedPrompt: true })
  registry.record('chat:s2', 'turn:r2', { ...origin, sessionId: 's2' })

  expect(settled('s2')).toEqual([])
  expect(settled('s1')).toEqual(['prompt:p1'])
  expect(settled('s1')).toEqual([])

  registry.record('chat:s1', 'prompt:p1', origin, { viewedPrompt: true })
  registry.record('chat:s3', 'turn:r3', { ...origin, sessionId: 's3' })
  registry.record('chat:s4', 'turn:r4', { ...origin, sessionId: 's4' })
  expect(registry.hasAnnouncement({ notificationId: 'prompt:p1' })).toBe(false)
  expect(settled('s1')).toEqual([])
})
