import { afterEach, expect, it } from 'vitest'
import type Database from '../../sqlite/sync-database'
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem
} from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { NativeChatBlock } from '../../../shared/native-chat/native-chat-types'
import {
  agentJournalItemSubagentId,
  isRootAgentJournalItem
} from '../../../shared/agent-session/journal/agent-session-journal-producer'
import { agentJournalItemPosition } from '../../../shared/agent-session/journal/agent-session-journal-position'
import { readAgentJournalTurn } from '../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import {
  JOURNAL_PREVIEW_ITEM_MAX_BYTES,
  projectJournalPreviewRow
} from './journal-preview-item-projection'
import { storeJournalItemOutput } from './journal-stored-output'
import { journalStoredItemRow } from './journal-stored-output-rows'
import { readJournalDomainItems } from './journal-sql-item-reads'
import {
  PREVIEW_PREFIX,
  PREVIEW_TARGET,
  insertPreviewRow,
  previewJournalDatabase
} from './journal-preview-rows.test-support'

const MAX = JOURNAL_PREVIEW_ITEM_MAX_BYTES
const MiB = 2 ** 20
const databases: Database.Database[] = []
afterEach(() => {
  for (const db of databases.splice(0)) {
    db.close()
  }
})

function item(body: AgentJournalItemBody, fields: Partial<AgentJournalRenderItem> = {}) {
  const base: AgentJournalRenderItem = {
    itemId: `item-${body.kind}`,
    revision: 3,
    sequence: 40,
    sequenceIndex: 2,
    observedAt: 1700,
    recovered: true,
    recoveredAt: 1800,
    turnScope: { kind: 'turn', turnItemId: 'turn-item-1' },
    agentId: 'task-7',
    parentAgentId: 'helper-1',
    providerParentRef: 'call-parent',
    producerKind: 'background',
    attempt: 2,
    body
  }
  return { ...base, ...fields }
}

const subagent: NativeChatBlock = {
  type: 'subagent',
  id: 'child-1',
  label: 'L'.repeat(1000),
  state: 'working',
  groupId: 'group-1',
  parentId: 'helper-1',
  lastMessage: 'm'.repeat(10_000)
}
const ownTask: NativeChatBlock = {
  type: 'background-task',
  taskId: 'task-7',
  kind: 'command',
  label: 'npm test',
  state: 'working',
  summary: 's'.repeat(10_000)
}

const smallTurn = item({
  kind: 'turn',
  turnId: 'turn-5',
  state: 'completed',
  providerTurnId: 'provider-turn-5',
  userItemId: 'user-5',
  startedAt: 1,
  completedAt: 2,
  durationMs: 1
})

const adversarial: Record<string, AgentJournalRenderItem> = {
  'tool-call': item({
    kind: 'tool-call',
    name: `shell${'n'.repeat(1000)}`,
    callId: 'call-1',
    input: { command: 'c'.repeat(6 * MiB), list: Array.from({ length: 200_000 }, (_, i) => i) },
    state: 'failed',
    endedAs: 'interrupted',
    output: { head: 'o'.repeat(20 * MiB), byteLength: 30 * MiB, digest: 'sha-out', truncated: true }
  }),
  message: item({
    kind: 'message',
    role: 'assistant',
    state: 'completed',
    blocks: [
      ...Array.from({ length: 100_000 }, (): NativeChatBlock => ({ type: 'text', text: 'hello' })),
      subagent,
      ownTask
    ]
  }),
  diff: item({
    kind: 'diff',
    path: '10000 files',
    paths: Array.from({ length: 10_000 }, (_, i) => `src/file-${i}.ts`),
    patch: {
      head: 'p'.repeat(10 * MiB),
      byteLength: 10 * MiB,
      digest: 'sha-patch',
      truncated: false
    }
  }),
  approval: item({
    kind: 'approval',
    title: 'Run?',
    detail: 'd'.repeat(1000),
    options: Array.from({ length: 10_000 }, (_, i) => ({ id: `o${i}`, label: `Option ${i}` })),
    resolution: {
      state: 'resolved',
      selectedOptionId: 'o1',
      resolvedBy: 'client',
      resolvedAt: 99
    }
  }),
  question: item({
    kind: 'question',
    question: 'Which?',
    options: [],
    questions: Array.from({ length: 1000 }, (_, i) => ({
      id: `q${i}`,
      question: `Question ${i}?`,
      multiSelect: false,
      options: [{ id: 'a', label: 'A'.repeat(50) }]
    })),
    resolution: { state: 'pending', selectedOptionId: null, resolvedBy: null, resolvedAt: null }
  }),
  status: item({
    kind: 'status',
    text: 't'.repeat(5 * MiB),
    presentation: 'history-catch-up',
    contextClear: { operationId: 'clear-1', afterFence: 3, clearedAt: 4 },
    turnLifecycle: {
      turnId: 'turn-9',
      state: 'interrupted',
      providerTurnId: 'provider-turn-9',
      userItemId: 'user-9',
      startedAt: 1,
      completedAt: 2
    }
  }),
  turn: smallTurn,
  'control characters': item({
    kind: 'tool-call',
    name: 'shell',
    input: null,
    state: 'running',
    output: {
      head: '\u0001'.repeat(40_000),
      byteLength: 40_000,
      digest: 'sha-ctl',
      truncated: true
    }
  }),
  'astral characters': item({
    kind: 'tool-call',
    name: 'shell',
    input: null,
    state: 'running',
    // 50k UTF-16 units, 100k UTF-8 bytes: within the ceiling by length, past it by bytes.
    output: { head: '😀'.repeat(25_000), byteLength: 100_000, digest: 'sha-emoji', truncated: true }
  })
}

function subagentFacts(value: AgentJournalRenderItem) {
  const blocks = value.body.kind === 'message' ? value.body.blocks : []
  return blocks.flatMap((block): object[] =>
    block.type === 'subagent'
      ? [{ id: block.id, state: block.state, groupId: block.groupId, parentId: block.parentId }]
      : block.type === 'background-task'
        ? [{ taskId: block.taskId, kind: block.kind, state: block.state }]
        : []
  )
}

function promisedTurn(value: AgentJournalRenderItem) {
  const turn = readAgentJournalTurn(value.body)
  return turn && [turn.turnId, turn.state, turn.providerTurnId, turn.userItemId]
}

function expectStructuralFacts(original: AgentJournalRenderItem, preview: AgentJournalRenderItem) {
  expect(preview).toMatchObject({
    itemId: original.itemId,
    revision: original.revision,
    sequence: original.sequence,
    observedAt: original.observedAt,
    recovered: original.recovered,
    recoveredAt: original.recoveredAt,
    turnScope: original.turnScope,
    agentId: original.agentId,
    parentAgentId: original.parentAgentId,
    providerParentRef: original.providerParentRef,
    producerKind: original.producerKind,
    attempt: original.attempt,
    body: { kind: original.body.kind }
  })
  expect(agentJournalItemSubagentId(preview)).toBe(agentJournalItemSubagentId(original))
  expect(isRootAgentJournalItem(preview)).toBe(isRootAgentJournalItem(original))
  expect(agentJournalItemPosition(preview)).toEqual(agentJournalItemPosition(original))
  expect(promisedTurn(preview)).toEqual(promisedTurn(original))
  expect(subagentFacts(preview)).toEqual(subagentFacts(original))
  if (original.body.kind === 'message' && preview.body.kind === 'message') {
    expect([preview.body.role, preview.body.state]).toEqual([
      original.body.role,
      original.body.state
    ])
  }
  if (original.body.kind === 'tool-call' && preview.body.kind === 'tool-call') {
    expect([preview.body.state, preview.body.endedAs]).toEqual([
      original.body.state,
      original.body.endedAs
    ])
  }
  // Transcript reconcile protects rows by these, so a skeleton must keep them.
  if (original.body.kind === 'status' && preview.body.kind === 'status') {
    expect([preview.body.presentation, preview.body.contextClear]).toEqual([
      original.body.presentation,
      original.body.contextClear
    ])
  }
  if (
    (original.body.kind === 'approval' || original.body.kind === 'question') &&
    (preview.body.kind === 'approval' || preview.body.kind === 'question')
  ) {
    expect(preview.body.resolution.state).toBe(original.body.resolution.state)
  }
}

function payloadOf(value: AgentJournalRenderItem) {
  return value.body.kind === 'tool-call'
    ? value.body.output
    : value.body.kind === 'diff'
      ? value.body.patch
      : undefined
}

// A newer host's turn row carries fields this build does not know.
const rows = Object.entries(adversarial).map(([name, value]): [string, string] => [
  name,
  name === 'turn'
    ? JSON.stringify(value).replace(
        '"body":{"kind":"turn"',
        `"body":{"kind":"turn","future":"${'f'.repeat(MiB)}"`
      )
    : JSON.stringify(value)
])

it.each(rows)(
  'projects a %s row within the ceiling, keeping every structural fact',
  (_name, json) => {
    const original: AgentJournalRenderItem = JSON.parse(json)
    const projection = projectJournalPreviewRow(json)
    const emitted = JSON.stringify(projection.item)
    expect(Buffer.byteLength(emitted, 'utf8')).toBe(projection.bytes)
    expect(projection.bytes).toBeLessThanOrEqual(MAX)
    expect(projection.alone).toBe(false)
    expect(JSON.parse(emitted)).toEqual(projection.item)
    expect(projection.item.shortened).toBe(true)
    expectStructuralFacts(original, projection.item)
    const payload = payloadOf(original)
    if (payload) {
      expect(payloadOf(projection.item)).toEqual({
        head: '',
        byteLength: payload.byteLength,
        digest: payload.digest,
        truncated: true
      })
    }
  }
)

it('returns a row that fits whole and unmarked, measured as emitted', () => {
  const original = smallTurn
  const projection = projectJournalPreviewRow(JSON.stringify(original))
  expect(projection.item).toEqual(original)
  expect(projection.item.shortened).toBeUndefined()
  expect(projection.bytes).toBe(Buffer.byteLength(JSON.stringify(original), 'utf8'))
})

it('projects a row whose re-serialized numbers outgrow the ceiling', () => {
  // `1e21` reads back as `1e+21`: stored within the ceiling, it is emitted past it.
  const original = item({ kind: 'tool-call', name: 'shell', input: [], state: 'completed' })
  const stored = JSON.stringify(original)
  const count = Math.ceil((MAX - stored.length) / 5) - 10
  const json = stored.replace('"input":[]', `"input":[${Array(count).fill('1e21').join(',')}]`)
  expect(Buffer.byteLength(json, 'utf8')).toBeLessThanOrEqual(MAX)
  expect(Buffer.byteLength(JSON.stringify(JSON.parse(json)), 'utf8')).toBeGreaterThan(MAX)
  const projection = projectJournalPreviewRow(json)
  expect(projection.bytes).toBeLessThanOrEqual(MAX)
  expect(projection.bytes).toBe(Buffer.byteLength(JSON.stringify(projection.item), 'utf8'))
  expect(projection.item.shortened).toBe(true)
})

it('cuts a long tool name on whole characters, and a lone surrogate as U+FFFD bytes', () => {
  const big = { head: 'x'.repeat(200_000), byteLength: 200_000, digest: 'd', truncated: true }
  const named = (name: string) =>
    projectJournalPreviewRow(
      JSON.stringify(item({ kind: 'tool-call', name, input: null, state: 'running', output: big }))
    ).item.body
  const wellFormed = named('😀一'.repeat(100))
  const lone = named('\ud800'.repeat(100))
  if (wellFormed.kind !== 'tool-call' || lone.kind !== 'tool-call') {
    throw new Error('expected tool calls')
  }
  // Emoji and CJK keep whole code points: the cut decodes to itself.
  expect(wellFormed.name).toBe('😀一'.repeat(9))
  expect(Buffer.from(wellFormed.name, 'utf8').toString('utf8')).toBe(wellFormed.name)
  // A lone surrogate counts the three bytes its U+FFFD replacement takes.
  expect(lone.name).toBe('\ud800'.repeat(21))
  expect(Buffer.byteLength(lone.name, 'utf8')).toBe(63)
})

it('cuts a long status presentation to 64 bytes and keeps only the context clear fields', () => {
  const presentation = '一'.repeat(40)
  const contextClear = { operationId: 'clear-1', afterFence: 3, clearedAt: 4 }
  const original = item({ kind: 'status', text: 't'.repeat(MiB), presentation, contextClear })
  // A newer host's context clear can carry fields this build does not know.
  const json = JSON.stringify(original).replace(
    '"clearedAt":4}',
    `"clearedAt":4,"future":"${'f'.repeat(MiB)}"}`
  )
  expect(json).toContain('"future"')
  const { item: preview } = projectJournalPreviewRow(json)
  if (preview.body.kind !== 'status') {
    throw new Error('expected a status row')
  }
  expect(preview.shortened).toBe(true)
  expect(preview.body.presentation).toBe('一'.repeat(21))
  expect(Buffer.byteLength(preview.body.presentation!, 'utf8')).toBeLessThanOrEqual(64)
  expect(preview.body.contextClear).toStrictEqual(contextClear)
})

it('refuses an Orca card row, which has no preview', () => {
  for (const kind of ['bot-item-note', 'automation-saved']) {
    const card = JSON.stringify({ ...smallTurn, body: { kind } })
    expect(() => projectJournalPreviewRow(card)).toThrow(`journal preview read a ${kind} row`)
  }
})

it('fits a status row keyed by three maximum-length identifiers', () => {
  const key = 'k'.repeat(27_657)
  const original = item(
    {
      kind: 'status',
      text: 't'.repeat(MiB),
      turnLifecycle: { turnId: key, state: 'running' }
    },
    { itemId: key, turnScope: { kind: 'turn', turnItemId: key } }
  )
  const projection = projectJournalPreviewRow(JSON.stringify(original))
  expect(projection.bytes).toBeLessThanOrEqual(MAX)
  expect(projection.alone).toBe(false)
  expectStructuralFacts(original, projection.item)
})

it('keeps only the own background task when the others outgrow the ceiling', () => {
  const others = Array.from({ length: 2000 }, (_, i): NativeChatBlock => ({
    type: 'background-task',
    taskId: `other-task-${i}-${'x'.repeat(40)}`,
    kind: 'command',
    label: '',
    state: 'done'
  }))
  const original = item({ kind: 'message', role: 'user', blocks: [...others, subagent, ownTask] })
  const projection = projectJournalPreviewRow(JSON.stringify(original))
  expect(projection.bytes).toBeLessThanOrEqual(MAX)
  expect(projection.alone).toBe(false)
  expect(subagentFacts(projection.item)).toEqual(
    subagentFacts(item({ kind: 'message', role: 'user', blocks: [subagent, ownTask] }))
  )
  expect(agentJournalItemSubagentId(projection.item)).toBe('helper-1')
})

it('marks a row whose identifiers alone outgrow the ceiling to go alone, uncut', () => {
  const turnId = 't'.repeat(120 * 1024)
  const turn = item({ kind: 'turn', turnId, state: 'running', userItemId: 'user-1' })
  const projection = projectJournalPreviewRow(JSON.stringify(turn))
  expect(projection.alone).toBe(true)
  expect(projection.item.shortened).toBe(true)
  expect(projection.bytes).toBeGreaterThan(MAX)
  expectStructuralFacts(turn, projection.item)

  const subagents = Array.from({ length: 1000 }, (_, i): NativeChatBlock => ({
    type: 'subagent',
    id: `child-${i}-${'y'.repeat(100)}`,
    label: 'x',
    state: 'completed',
    groupId: 'group-1'
  }))
  const message = item({
    kind: 'message',
    role: 'assistant',
    blocks: [{ ...ownTask, taskId: 'other-task' }, ...subagents, ownTask]
  })
  const crowded = projectJournalPreviewRow(JSON.stringify(message))
  expect(crowded.alone).toBe(true)
  expect(crowded.item.shortened).toBe(true)
  expect(subagentFacts(crowded.item)).toEqual(
    subagentFacts(item({ kind: 'message', role: 'assistant', blocks: [...subagents, ownTask] }))
  )
  expect(agentJournalItemSubagentId(crowded.item)).toBe('helper-1')
})

it('previews a stored output it cannot read, while a fork copy keeps the whole input', () => {
  const db = previewJournalDatabase()
  databases.push(db)
  const input = { command: 'i'.repeat(MiB) }
  const text = 'line of tool output\n'.repeat(2000)
  const stored = storeJournalItemOutput(
    item({
      kind: 'tool-call',
      name: 'shell',
      input,
      state: 'completed',
      output: { head: text, byteLength: text.length, digest: 'sha-text', truncated: false }
    })
  )
  if (!stored) {
    throw new Error('expected a stored output')
  }
  // The row names a stored output whose blob is gone.
  const payload = JSON.stringify(stored.item)
  insertPreviewRow(db, stored.item, payload)
  const preview = readJournalDomainItems(db, PREVIEW_TARGET, {
    kind: 'items-by-kind',
    kinds: ['tool-call'],
    afterOrdinal: -1,
    limit: 10,
    outputs: 'preview'
  })
  expect(preview.kind === 'items-by-kind' && preview.items.length).toBe(1)
  if (preview.kind === 'items-by-kind') {
    expect(Buffer.byteLength(JSON.stringify(preview.items[0]), 'utf8')).toBeLessThanOrEqual(MAX)
  }

  const other = previewJournalDatabase()
  databases.push(other)
  const copy = journalStoredItemRow(other, PREVIEW_PREFIX, stored.item, payload, [])
  const copied: AgentJournalRenderItem = JSON.parse(copy.payload)
  expect(copied.body.kind === 'tool-call' && copied.body.input).toEqual(input)
  expect(copied.body.kind === 'tool-call' && copied.body.output).toEqual({
    head: '',
    byteLength: text.length,
    digest: 'sha-text',
    truncated: true
  })
})
