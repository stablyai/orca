import { describe, expect, it } from 'vitest'
import { applyAgentSessionConversationNames } from './agent-session-conversation-names'
import type { AgentSessionConversationName, AgentSessionStatusEvent } from '../agent-session-wire'

describe('applyAgentSessionConversationNames', () => {
  it('mutates the existing map in place across status, snapshot, and removed events', () => {
    const names = new Map<string, AgentSessionConversationName>()
    const statusEvent: Extract<AgentSessionStatusEvent, { type: 'status' }> = {
      type: 'status',
      session: {
        sessionId: 'sess-1',
        workspaceId: 'ws-1',
        agent: 'claude',
        status: 'idle',
        latestPrompt: '',
        updatedAt: 1000,
        conversationName: 'First title',
        forkedFrom: null
      }
    }

    expect(applyAgentSessionConversationNames(names, statusEvent)).toBe(true)
    expect(names.get('sess-1')?.conversationName).toBe('First title')

    // Re-applying identical status makes no mutation and returns false.
    expect(applyAgentSessionConversationNames(names, statusEvent)).toBe(false)

    // Updating the title mutates the same Map instance in place.
    const renamedEvent: Extract<AgentSessionStatusEvent, { type: 'status' }> = {
      ...statusEvent,
      session: {
        ...statusEvent.session,
        conversationName: 'Renamed title',
        conversationNameSource: 'user'
      }
    }
    expect(applyAgentSessionConversationNames(names, renamedEvent)).toBe(true)
    expect(names.get('sess-1')?.conversationName).toBe('Renamed title')

    // Snapshot applies both sessions and historical conversationNames and preserves previous agent when omitted.
    const snapshotEvent: Extract<AgentSessionStatusEvent, { type: 'snapshot' }> = {
      type: 'snapshot',
      sessions: [],
      conversationNames: [
        { sessionId: 'sess-1', conversationName: 'Legacy note title', forkedFrom: null },
        { sessionId: 'sess-2', agent: 'codex', conversationName: 'Historical', forkedFrom: null }
      ]
    }
    expect(applyAgentSessionConversationNames(names, snapshotEvent)).toBe(true)
    expect(names.get('sess-1')?.agent).toBe('claude')
    expect(names.get('sess-1')?.conversationName).toBe('Legacy note title')
    expect(names.get('sess-2')?.conversationName).toBe('Historical')
    expect(names.size).toBe(2)

    // Removed events never mutate the naming map.
    expect(
      applyAgentSessionConversationNames(names, { type: 'removed', sessionIds: ['sess-1'] })
    ).toBe(false)
    expect(names.size).toBe(2)
  })
})
