// Perf contract (PR #52724 / waived #52768 finding): closing a tab or cancelling a launch
// must delete selection controllers by key in O(1), never scanning every controller (N vs 10N).

import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  forgetStructuredSessionSelection,
  structuredSessionSelectionController
} from './structured-agent-session-selection-controller'

describe('structured-agent-session selection controller cleanup perf contract', () => {
  const createdSessions: string[] = []

  afterEach(() => {
    for (const sessionId of createdSessions) {
      forgetStructuredSessionSelection(sessionId, { kind: 'local' })
    }
    createdSessions.length = 0
  })

  it.each([50, 500])(
    'forgets a session without iterating the controller map across %i active sessions',
    (count) => {
      const target = { kind: 'local' as const }
      const controllers = Array.from({ length: count }, (_, index) => {
        const sessionId = `perf-session-${count}-${index}`
        createdSessions.push(sessionId)
        return {
          sessionId,
          controller: structuredSessionSelectionController(target, sessionId, 'codex')
        }
      })

      const mapIteratorSpy = vi.spyOn(Map.prototype, Symbol.iterator)
      try {
        forgetStructuredSessionSelection(controllers[0].sessionId, target)
        expect(mapIteratorSpy).not.toHaveBeenCalled()
      } finally {
        mapIteratorSpy.mockRestore()
      }

      expect(controllers[0].controller.isCurrent()).toBe(false)
      expect(controllers[count - 1].controller.isCurrent()).toBe(true)
    }
  )
})
