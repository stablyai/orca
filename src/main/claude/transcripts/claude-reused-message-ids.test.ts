import { expect, it } from 'vitest'
import { agentJournalItemKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { JournalHistoryItem } from '../../native-chat/agent-session-journal/journal-history-items'
import {
  claudeThinkingIdentity,
  readClaudeMessageEnvelope
} from '../structured/journal/claude-structured-item-translation'
import {
  claudeTranscriptAssistantIdentities,
  createClaudeImportAssistantIdentityResolver,
  createClaudeReusedMessageIdObserver
} from './claude-reused-message-ids'
import { createClaudeTranscriptImportPlan } from './claude-transcript-import-plan'
import { createClaudeTranscriptItemReader } from './claude-transcript-item-reader'

let uuid = 0
const assistant = (id: string, apiBlockIndex: number, thinking = false) => ({
  type: 'assistant',
  uuid: `row-${uuid++}`,
  apiBlockIndex,
  session_id: 'session',
  parent_tool_use_id: null,
  message: {
    id,
    type: 'message',
    role: 'assistant',
    content: thinking ? [{ type: 'thinking', thinking: 'Hmm' }] : [{ type: 'text', text: id }]
  }
})
const user = { type: 'user', uuid: `row-${uuid++}`, message: { role: 'user', content: [] } }
const keysOf = (row: Record<string, unknown>, reused: string[]) => {
  const { source, frame } = claudeTranscriptAssistantIdentities(
    readClaudeMessageEnvelope(row)!,
    row,
    new Set(reused)
  )
  return { source: source && agentJournalItemKey(source), frame: agentJournalItemKey(frame) }
}
const reusedIdsOf = (rows: Record<string, unknown>[]) => {
  const reusedIds = createClaudeReusedMessageIdObserver()
  rows.forEach(reusedIds.observe)
  return reusedIds
}
const keyOf = (uuid: string) =>
  agentJournalItemKey({ provider: 'claude', sessionId: 'session', uuid })

// A message's own blocks differ in index, so a repeated index under an id is another message.
it("names an id its transcript shows on two messages, never one a message's blocks share", () => {
  expect(
    reusedIdsOf([
      assistant('msg_gemini', 0),
      assistant('msg_gemini', 1),
      user,
      assistant('msg_gemini', 0)
    ]).has('msg_gemini')
  ).toBe(true)
  expect(reusedIdsOf([assistant('msg_a', 0), assistant('msg_a', 1)]).has('msg_a')).toBe(false)
})

// The live stream saves such a block under its final frame's id, so the transcript row must not
// look by its source block: there it would find another message's row, and revise that.
it("has a reused id's transcript row look only where the live stream saved its block", () => {
  const thinking = assistant('msg_gemini', 1, true)
  expect(keysOf(thinking, ['msg_gemini'])).toEqual({
    source: null,
    frame: agentJournalItemKey(claudeThinkingIdentity('session', thinking.uuid))
  })
  const text = assistant('msg_a', 2)
  expect(keysOf(text, ['msg_gemini'])).toEqual({
    source: keyOf('block:msg_a:2'),
    frame: keyOf(text.uuid)
  })
})

// Catch-up from msg2's row has not seen msg1's, so the id's source block still names msg1's reply.
it("restores a reused id's reply onto its own saved frame row, not the source block", async () => {
  const savedReply = (uuid: string, text: string): JournalHistoryItem => {
    const key = keyOf(uuid)
    return {
      key,
      canonicalItemId: key,
      removed: false,
      item: {
        itemId: key,
        revision: 1,
        body: { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text }] },
        sequence: 1,
        observedAt: 1
      }
    }
  }
  const saved = new Map(
    [savedReply('block:msg_gw:0', 'First reply.'), savedReply('final-2', 'Second')].map((entry) => [
      entry.key,
      entry
    ])
  )
  const items = await createClaudeTranscriptItemReader(
    {
      historyItems: async (keys) => keys.flatMap((key) => saved.get(key) ?? []),
      claudeHistoryPrompts: async () => []
    },
    'orca',
    [],
    []
  )
  const plan = createClaudeTranscriptImportPlan({
    sessionId: 'orca',
    providerSessionId: 'session',
    epoch: 'epoch',
    items,
    rewound: false,
    check: () => {}
  })
  const msg2 = {
    type: 'assistant',
    uuid: 'final-2',
    sessionId: 'session',
    apiBlockIndex: 0,
    timestamp: '2026-12-05T10:00:00.000Z',
    message: { id: 'msg_gw', role: 'assistant', content: [{ type: 'text', text: 'Second reply.' }] }
  }
  await items.loadRow(msg2, 'session')
  await plan.restore(msg2)
  const mutations = (await plan.finish())?.flatMap((entry) => entry.mutations) ?? []
  plan.dispose()
  expect(
    mutations.flatMap((row) =>
      row.kind === 'item' ? [[agentJournalItemKey(row.identity), row.body]] : []
    )
  ).toEqual([
    [
      keyOf('final-2'),
      expect.objectContaining({ blocks: [{ type: 'text', text: 'Second reply.' }] })
    ]
  ])
})

// A new turn's unsaved reply must not overwrite an earlier turn's saved `block:<id>:<index>` row,
// even when catch-up has only seen that single reply in the tail.
it('keeps a new turn reply off an earlier turn source block during catch-up', async () => {
  const turn1Key = agentJournalItemKey({
    provider: 'orca',
    clientMessageId: 'claude-turn:session:t1'
  })
  const firstKey = keyOf('block:msg_gw:0')
  const saved = new Map<string, JournalHistoryItem>([
    [
      turn1Key,
      {
        key: turn1Key,
        canonicalItemId: turn1Key,
        removed: false,
        item: {
          itemId: turn1Key,
          revision: 1,
          body: {
            kind: 'turn',
            turnId: 't1',
            state: 'completed',
            outcome: 'success',
            startedAt: 1
          },
          sequence: 1,
          observedAt: 1
        }
      }
    ],
    [
      firstKey,
      {
        key: firstKey,
        canonicalItemId: firstKey,
        removed: false,
        item: {
          itemId: firstKey,
          revision: 1,
          body: { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'Turn 1.' }] },
          sequence: 2,
          observedAt: 2,
          turnScope: { kind: 'turn', turnItemId: turn1Key }
        }
      }
    ]
  ])
  const items = await createClaudeTranscriptItemReader(
    {
      historyItems: async (keys) => keys.flatMap((key) => saved.get(key) ?? []),
      claudeHistoryPrompts: async () => []
    },
    'orca',
    [],
    [turn1Key]
  )
  const plan = createClaudeTranscriptImportPlan({
    sessionId: 'orca',
    providerSessionId: 'session',
    epoch: 'epoch',
    items,
    rewound: false,
    check: () => {}
  })
  const u2 = {
    type: 'user',
    uuid: 'u2',
    parentUuid: 'f1',
    sessionId: 'session',
    timestamp: '2026-12-06T10:01:00.000Z',
    message: { role: 'user', content: 'Turn 2 prompt' }
  }
  const f2 = {
    type: 'assistant',
    uuid: 'f2',
    parentUuid: 'u2',
    sessionId: 'session',
    apiBlockIndex: 0,
    timestamp: '2026-12-06T10:01:05.000Z',
    message: { id: 'msg_gw', role: 'assistant', content: [{ type: 'text', text: 'Turn 2.' }] }
  }
  await items.loadRows([u2, f2], 'session')
  await plan.restore(u2)
  await plan.restore(f2)
  const mutations = (await plan.finish())?.flatMap((entry) => entry.mutations) ?? []
  plan.dispose()
  expect(
    mutations.flatMap((row) =>
      row.kind === 'item' && row.body.kind === 'message' && row.body.role === 'assistant'
        ? [[agentJournalItemKey(row.identity), row.body]]
        : []
    )
  ).toEqual([
    [keyOf('f2'), expect.objectContaining({ blocks: [{ type: 'text', text: 'Turn 2.' }] })]
  ])
})

// First-turn recovery completes a saved partial source block once (never claiming it twice across
// subsequent replies, even after the first match establishes turn scope).
it('completes the first reused source block once on first-turn recovery without duplicating it', async () => {
  const turn1Key = agentJournalItemKey({
    provider: 'orca',
    clientMessageId: 'claude-turn:session:t1'
  })
  const firstKey = keyOf('block:msg_gw:0')
  const saved = new Map<string, JournalHistoryItem>([
    [
      turn1Key,
      {
        key: turn1Key,
        canonicalItemId: turn1Key,
        removed: false,
        item: {
          itemId: turn1Key,
          revision: 1,
          body: {
            kind: 'turn',
            turnId: 't1',
            state: 'completed',
            outcome: 'success',
            startedAt: 1
          },
          sequence: 1,
          observedAt: 1
        }
      }
    ],
    [
      firstKey,
      {
        key: firstKey,
        canonicalItemId: firstKey,
        removed: false,
        item: {
          itemId: firstKey,
          revision: 1,
          body: {
            kind: 'message',
            role: 'assistant',
            blocks: [{ type: 'text', text: 'Step 1' }]
          },
          sequence: 2,
          observedAt: 2,
          turnScope: { kind: 'turn', turnItemId: turn1Key }
        }
      }
    ]
  ])
  const items = await createClaudeTranscriptItemReader(
    {
      historyItems: async (keys) => keys.flatMap((key) => saved.get(key) ?? []),
      claudeHistoryPrompts: async () => []
    },
    'orca',
    [],
    [turn1Key]
  )
  const plan = createClaudeTranscriptImportPlan({
    sessionId: 'orca',
    providerSessionId: 'session',
    epoch: 'epoch',
    items,
    rewound: false,
    check: () => {},
    initialReusedIds: ['msg_gw'],
    fromConversationStart: true
  })
  const f1 = {
    type: 'assistant',
    uuid: 'f1',
    parentUuid: null,
    sessionId: 'session',
    apiBlockIndex: 0,
    timestamp: '2026-12-06T10:00:00.000Z',
    message: { id: 'msg_gw', role: 'assistant', content: [{ type: 'text', text: 'Step 1.' }] }
  }
  const f2 = {
    type: 'assistant',
    uuid: 'f2',
    parentUuid: 'f1',
    sessionId: 'session',
    apiBlockIndex: 0,
    timestamp: '2026-12-06T10:00:05.000Z',
    message: { id: 'msg_gw', role: 'assistant', content: [{ type: 'text', text: 'Step 2.' }] }
  }
  await items.loadRows([f1, f2], 'session')
  await plan.restore(f1)
  await plan.restore(f2)
  const mutations = (await plan.finish())?.flatMap((entry) => entry.mutations) ?? []
  plan.dispose()
  expect(
    mutations.flatMap((row) =>
      row.kind === 'item' && row.body.kind === 'message' && row.body.role === 'assistant'
        ? [[agentJournalItemKey(row.identity), row.body]]
        : []
    )
  ).toEqual([
    [firstKey, expect.objectContaining({ blocks: [{ type: 'text', text: 'Step 1.' }] })],
    [keyOf('f2'), expect.objectContaining({ blocks: [{ type: 'text', text: 'Step 2.' }] })]
  ])
})

// A same-UUID revision stays on its source block, while a known-reused reply cannot overwrite one.
it('revises same-uuid updates in place and protects incompatible saved source blocks', async () => {
  const uniqueSource = keyOf('block:msg_unique:0')
  const reusedSource = keyOf('block:msg_gw:0')
  const saved = new Map<string, JournalHistoryItem>([
    [
      reusedSource,
      {
        key: reusedSource,
        canonicalItemId: reusedSource,
        removed: false,
        item: {
          itemId: reusedSource,
          revision: 1,
          body: {
            kind: 'message',
            role: 'assistant',
            blocks: [{ type: 'text', text: 'Old reply' }]
          },
          sequence: 1,
          observedAt: 1
        }
      }
    ]
  ])
  const items = await createClaudeTranscriptItemReader(
    {
      historyItems: async (keys) => keys.flatMap((key) => saved.get(key) ?? []),
      claudeHistoryPrompts: async () => []
    },
    'orca',
    [],
    [reusedSource]
  )
  const plan = createClaudeTranscriptImportPlan({
    sessionId: 'orca',
    providerSessionId: 'session',
    epoch: 'epoch',
    items,
    rewound: false,
    check: () => {},
    initialReusedIds: ['msg_gw']
  })
  const partial = {
    type: 'assistant',
    uuid: 'f-same',
    requestId: 'req-1',
    sessionId: 'session',
    apiBlockIndex: 0,
    timestamp: '2026-12-06T10:00:00.000Z',
    message: { id: 'msg_unique', role: 'assistant', content: [{ type: 'text', text: 'partial' }] }
  }
  const complete = {
    ...partial,
    message: { id: 'msg_unique', role: 'assistant', content: [{ type: 'text', text: 'complete' }] }
  }
  const laterReused = {
    type: 'assistant',
    uuid: 'f-latest',
    sessionId: 'session',
    apiBlockIndex: 0,
    timestamp: '2026-12-06T10:01:00.000Z',
    message: { id: 'msg_gw', role: 'assistant', content: [{ type: 'text', text: 'Latest reply' }] }
  }
  await items.loadRows([partial, complete, laterReused], 'session')
  await plan.restore(partial)
  await plan.restore(complete)
  await plan.restore(laterReused)
  const mutations = (await plan.finish())?.flatMap((entry) => entry.mutations) ?? []
  plan.dispose()
  expect(
    mutations.flatMap((row) =>
      row.kind === 'item' && row.body.kind === 'message' && row.body.role === 'assistant'
        ? [[agentJournalItemKey(row.identity), row.body]]
        : []
    )
  ).toEqual([
    [uniqueSource, expect.objectContaining({ blocks: [{ type: 'text', text: 'complete' }] })],
    [
      keyOf('f-latest'),
      expect.objectContaining({ blocks: [{ type: 'text', text: 'Latest reply' }] })
    ]
  ])
})

// A same-uuid revision keeps its claimed source block even if an intervening row marks the id reused.
it('retains a claimed source block across a same-uuid revision after reuse is marked', () => {
  const runningKey = keyOf('block:msg_mix:0')
  const earlierKey = keyOf('block:msg_mix:1')
  const savedRows = new Map([
    [
      runningKey,
      {
        itemId: runningKey,
        revision: 1,
        sequence: 2,
        observedAt: 2,
        turnScope: { kind: 'turn' as const, turnItemId: 'turn-active' },
        body: {
          kind: 'message' as const,
          role: 'assistant' as const,
          state: 'running' as const,
          blocks: [{ type: 'text' as const, text: 'Part' }]
        }
      }
    ],
    [
      earlierKey,
      {
        itemId: earlierKey,
        revision: 1,
        sequence: 1,
        observedAt: 1,
        turnScope: { kind: 'turn' as const, turnItemId: 'turn-old' },
        body: {
          kind: 'message' as const,
          role: 'assistant' as const,
          blocks: [{ type: 'text' as const, text: 'Old' }]
        }
      }
    ]
  ])
  const resolver = createClaudeImportAssistantIdentityResolver({
    saved: (key) => savedRows.get(key) ?? null,
    fromConversationStart: false,
    afterSavedLeaf: true
  })
  const rowA1 = {
    type: 'assistant',
    uuid: 'uuid-a',
    session_id: 'session',
    apiBlockIndex: 0,
    message: { id: 'msg_mix', role: 'assistant', content: [{ type: 'text', text: 'Part 1' }] }
  }
  const rowB = {
    type: 'assistant',
    uuid: 'uuid-b',
    session_id: 'session',
    apiBlockIndex: 1,
    message: { id: 'msg_mix', role: 'assistant', content: [{ type: 'text', text: 'Other' }] }
  }
  const rowA2 = {
    ...rowA1,
    message: { id: 'msg_mix', role: 'assistant', content: [{ type: 'text', text: 'Part 1 done' }] }
  }
  resolver.observe(rowA1)
  expect(
    resolver
      .resolve(readClaudeMessageEnvelope(rowA1)!, rowA1, 'turn-active')
      .map(agentJournalItemKey)
  ).toEqual([runningKey, keyOf('uuid-a')])
  resolver.observe(rowB)
  expect(
    resolver.resolve(readClaudeMessageEnvelope(rowB)!, rowB, 'turn-active').map(agentJournalItemKey)
  ).toEqual([keyOf('uuid-b')])
  resolver.observe(rowA2)
  expect(
    resolver
      .resolve(readClaudeMessageEnvelope(rowA2)!, rowA2, 'turn-active')
      .map(agentJournalItemKey)
  ).toEqual([runningKey, keyOf('uuid-a')])
})
