import { describe, expect, it } from 'vitest'
import type { AgentStatusEntry } from '../../../../../shared/agent-status/contracts/agent-status-types'
import { createAgentListVerdictTracker } from './agent-list-verdict-tracker'

const BASE_TIME = 1_800_000_000_000

function doneEntry(paneKey: string, overrides: Partial<AgentStatusEntry> = {}): AgentStatusEntry {
  return {
    paneKey,
    state: 'done',
    prompt: '',
    updatedAt: BASE_TIME,
    stateStartedAt: BASE_TIME,
    stateHistory: [],
    ...overrides
  }
}

describe('createAgentListVerdictTracker session boundaries', () => {
  it('omits unread for unacknowledged session-boundary done entries while keeping finished turns unread', () => {
    const tracker = createAgentListVerdictTracker()
    const changes = tracker.collect({
      threads: [],
      thread: () => undefined,
      statuses: new Map([
        ['chat:empty', doneEntry('chat:empty', { sessionBoundary: true })],
        ['chat:finished', doneEntry('chat:finished')]
      ]),
      acknowledgedAt: {}
    })
    expect(changes.changed).toEqual({
      'chat:empty': { listed: false },
      'chat:finished': { listed: false, unread: true }
    })
  })
})
