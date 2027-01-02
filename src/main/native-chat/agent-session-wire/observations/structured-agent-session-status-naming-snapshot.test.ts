import { expect, it, vi } from 'vitest'
import type {
  AgentSessionConversationName,
  AgentSessionStatusEvent
} from '#shared/agent-session/agent-session-wire'
import {
  applyAgentSessionConversationNames,
  foldAgentSessionConversationNames,
  type AgentSessionConversationNames
} from '#shared/agent-session/conversation-naming/agent-session-conversation-names'
import type { AgentSessionConversationView } from '#shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { MOBILE_BRIDGE_STREAM_EVENT_PAYLOAD_BUDGET_BYTES } from '#shared/mobile-bridge/mobile-bridge-frame-bytes'
import { StructuredAgentSessionStatusFeed } from './structured-agent-session-status-feed'

it('splits saved chat names into frames a phone accepts, all before the status snapshot', () => {
  const records = Array.from({ length: 1201 }, (_, index) => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: naming snapshots read only these fields.
    return {
      sessionId: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
      provider: 'claude',
      conversationName: '名'.repeat(200),
      conversationNameSource: 'user',
      forkedFrom: null
    } as unknown as AgentSessionConversationView
  })
  const active = [records[3]!.sessionId]
  const events: AgentSessionStatusEvent[] = []
  new StructuredAgentSessionStatusFeed({
    sessions: new Map(),
    getConversation: () => null,
    listConversations: () => records,
    namingActiveSessionIds: () => active,
    now: () => 1_000,
    logger: { warn: vi.fn(), error: vi.fn() }
  }).subscribe({ id: 'phone', emit: (event) => events.push(event) })

  const desktop = new Map<string, AgentSessionConversationName>()
  let mobile: AgentSessionConversationNames = new Map()
  const naming = events.slice(0, -1)
  expect(naming).toHaveLength(3)
  for (const event of naming) {
    expect(event).toMatchObject({ sessions: [], namingActiveSessionIds: active })
    expect(Buffer.byteLength(JSON.stringify(event))).toBeLessThan(
      MOBILE_BRIDGE_STREAM_EVENT_PAYLOAD_BUDGET_BYTES
    )
    applyAgentSessionConversationNames(desktop, event)
    mobile = foldAgentSessionConversationNames(mobile, event)
  }
  expect([...desktop.keys()]).toEqual(records.map(({ sessionId }) => sessionId))
  expect(mobile).toEqual(desktop)
  expect(events.at(-1)).toEqual({ type: 'snapshot', sessions: [] })
})

it('calls a saved chat unused only while its record shows no use', () => {
  const turn = { state: 'settled', at: 1, prompt: '' }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: naming snapshots read only these fields.
  const records = [
    { sessionId: 'unused' },
    { sessionId: 'sent', lastTurn: turn },
    { sessionId: 'cleared', providerContextBoundary: { operationId: 'clear' } },
    { sessionId: 'rewound', rewind: { phase: 'completed' } },
    { sessionId: 'named', conversationName: 'Name' }
  ] as unknown as AgentSessionConversationView[]
  const names = new Map<string, AgentSessionConversationName>()
  new StructuredAgentSessionStatusFeed({
    sessions: new Map(),
    getConversation: () => null,
    listConversations: () => records,
    now: () => 1_000,
    logger: { warn: vi.fn(), error: vi.fn() }
  }).subscribe({ id: 'desktop', emit: (event) => applyAgentSessionConversationNames(names, event) })

  expect([...names.values()].filter((note) => note.unused).map((note) => note.sessionId)).toEqual([
    'unused'
  ])
  expect([...names.values()].filter((note) => note.noPrompt).map((note) => note.sessionId)).toEqual(
    ['unused', 'named']
  )
  expect(names.size).toBe(5)
})

it('publishes a regeneration failure even on an unnamed chat', () => {
  const turn = { state: 'settled', at: 1, prompt: '' }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: naming snapshots read only these fields.
  const records = [
    { sessionId: 'unnamed', lastTurn: turn }
  ] as unknown as AgentSessionConversationView[]
  const names = new Map<string, AgentSessionConversationName>()
  new StructuredAgentSessionStatusFeed({
    sessions: new Map(),
    getConversation: () => null,
    listConversations: () => records,
    namingFailure: (id) =>
      id === 'unnamed' ? { message: 'Naming failed', failedAt: 42, forName: '' } : undefined,
    now: () => 1_000,
    logger: { warn: vi.fn(), error: vi.fn() }
  }).subscribe({ id: 'desktop', emit: (event) => applyAgentSessionConversationNames(names, event) })

  expect(names.get('unnamed')?.namingError).toEqual({ message: 'Naming failed', failedAt: 42 })
})
