import { expect, it } from 'vitest'
import { agentJournalItemKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalItemBody } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { createLegacyProviderTimelineIdentityScheme } from '../../../native-chat/agent-session-timeline/provider-timeline-identity'
import { providerKey } from '../../../native-chat/agent-session-timeline/provider-timeline-rows'
import {
  createPiHistoryImportPlan,
  piHistoryEntryIdentity,
  type PiSessionEntry
} from './rpc-history-import'
import { notePiRunRow, piInterruptedRun, resumablePiRun } from './rpc-history-interrupted-run'

const CHAT = 'chat-1'
const FILE = '/sessions/pi.jsonl'
const live = (key: string) =>
  createLegacyProviderTimelineIdentityScheme({ agent: 'pi', sessionId: CHAT }).item({
    namespace: CHAT,
    family: 'item',
    key: providerKey(key),
    thread: null
  })
const scope = { kind: 'turn' as const, turnItemId: 'turn-1' }

const entry = (id: string, parentId: string | null, message: Record<string, unknown>) =>
  ({
    id,
    parentId,
    type: 'message',
    timestamp: '2026-11-30T00:00:00.000Z',
    message
  }) satisfies PiSessionEntry

/** The run a quit cut off: the chat showed its prompt, half an answer and a running call. */
function interruptedRun(after: number) {
  const run = piInterruptedRun(after)
  const rows: [string | null, AgentJournalItemBody][] = [
    [null, { kind: 'turn', turnId: 'turn-1', state: 'running' }],
    [null, { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Fix it' }] }],
    [
      'message:g1:t1000:0:assistant',
      { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'Look' }] }
    ],
    [
      'tool:call-1',
      {
        kind: 'tool-call',
        name: 'bash',
        callId: 'call-1',
        input: { command: 'ls' },
        state: 'running'
      }
    ]
  ]
  rows.forEach(([key, body], index) =>
    notePiRunRow(
      run,
      CHAT,
      {
        identity: key ? live(key) : { provider: 'orca', clientMessageId: `send-${index}` },
        sequence: after + 1 + index,
        body
      },
      scope,
      body.kind === 'message' && body.role === 'user'
    )
  )
  return run
}

// Pi saved the whole run while no app read it, then the terminal carried the session on.
const path = [
  entry('u1', null, { role: 'user', content: 'Fix it', timestamp: 900 }),
  entry('a1', 'u1', {
    role: 'assistant',
    timestamp: 1000,
    content: [
      { type: 'text', text: 'Looking at the files' },
      { type: 'toolCall', id: 'call-1', name: 'bash', arguments: { command: 'ls' } }
    ]
  }),
  entry('r1', 'a1', {
    role: 'toolResult',
    toolCallId: 'call-1',
    content: [{ type: 'text', text: 'a.ts' }]
  }),
  entry('a2', 'r1', {
    role: 'assistant',
    timestamp: 2000,
    content: [{ type: 'text', text: 'Done' }]
  }),
  entry('u2', 'a2', { role: 'user', content: 'From the terminal', timestamp: 3000 })
]

it('imports a run Pi finished alone once, over what the chat showed, from its first turn or a later one', async () => {
  for (const claim of [null, { sequence: 5 }]) {
    const run = resumablePiRun(interruptedRun(claim?.sequence ?? 0), claim, 0)
    expect(run).not.toBeNull()
    const plan = await createPiHistoryImportPlan({
      sessionFile: FILE,
      epoch: 'epoch',
      reads: { historyItems: async () => [] },
      path,
      rewound: false,
      divider: true,
      check: () => {},
      run: run!
    })
    const written = (plan?.mutations ?? []).flatMap((row) =>
      row.kind === 'item' ? [{ key: agentJournalItemKey(row.identity), body: row.body }] : []
    )
    const at = (identity: Parameters<typeof agentJournalItemKey>[0]) =>
      written.filter((row) => row.key === agentJournalItemKey(identity)).map((row) => row.body)
    // The chat's own prompt is never imported again.
    expect(at(piHistoryEntryIdentity(FILE, 'u1'))).toEqual([])
    // The half-shown answer and the running call are written over whole, on their own rows.
    expect(at(live('message:g1:t1000:0:assistant'))).toEqual([
      {
        kind: 'message',
        role: 'assistant',
        blocks: [{ type: 'text', text: 'Looking at the files' }]
      }
    ])
    expect(at(live('tool:call-1'))).toMatchObject([
      { kind: 'tool-call', state: 'completed', output: { head: 'a.ts' } }
    ])
    expect(at(piHistoryEntryIdentity(FILE, 'a1'))).toEqual([])
    expect(at(piHistoryEntryIdentity(FILE, 'r1'))).toEqual([])
    // What the run never showed comes in once; only the terminal's prompt follows a divider.
    expect(at(piHistoryEntryIdentity(FILE, 'a2'))).toHaveLength(1)
    const order = written.map((row) => row.key)
    const divider = order.findIndex((key) => key.includes('continued-outside'))
    expect(order.filter((key) => key.includes('continued-outside'))).toHaveLength(1)
    expect(divider).toBe(order.indexOf(agentJournalItemKey(piHistoryEntryIdentity(FILE, 'u2'))) - 1)
  }
  // Two turns since the claim, or a first turn after imported history, stay as they are.
  const twice = interruptedRun(5)
  twice.turns = 2
  expect(resumablePiRun(twice, { sequence: 5 }, 0)).toBeNull()
  expect(resumablePiRun(interruptedRun(0), null, 3)).toBeNull()
})

it('does not duplicate tool calls from a tool-only assistant message on interrupted-run recovery', async () => {
  const run = piInterruptedRun(0)
  const rows: [string | null, AgentJournalItemBody][] = [
    [null, { kind: 'turn', turnId: 'turn-1', state: 'running' }],
    [null, { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Run it' }] }],
    [
      'tool:call-only-1',
      {
        kind: 'tool-call',
        name: 'bash',
        callId: 'call-only-1',
        input: { command: 'pwd' },
        state: 'running'
      }
    ]
  ]
  rows.forEach(([key, body], index) =>
    notePiRunRow(
      run,
      CHAT,
      {
        identity: key ? live(key) : { provider: 'orca', clientMessageId: `send-${index}` },
        sequence: index + 1,
        body
      },
      scope,
      body.kind === 'message' && body.role === 'user'
    )
  )
  const toolOnlyPath = [
    entry('u1', null, { role: 'user', content: 'Run it', timestamp: 900 }),
    entry('a1', 'u1', {
      role: 'assistant',
      timestamp: 1000,
      content: [
        { type: 'toolCall', id: 'call-only-1', name: 'bash', arguments: { command: 'pwd' } }
      ]
    }),
    entry('r1', 'a1', {
      role: 'toolResult',
      toolCallId: 'call-only-1',
      content: [{ type: 'text', text: '/repo' }]
    })
  ]
  const plan = await createPiHistoryImportPlan({
    sessionFile: FILE,
    epoch: 'epoch',
    reads: { historyItems: async () => [] },
    path: toolOnlyPath,
    rewound: false,
    divider: false,
    check: () => {},
    run: resumablePiRun(run, null, 0)!
  })
  const written = (plan?.mutations ?? []).flatMap((row) =>
    row.kind === 'item' ? [{ key: agentJournalItemKey(row.identity), body: row.body }] : []
  )
  const at = (identity: Parameters<typeof agentJournalItemKey>[0]) =>
    written.filter((row) => row.key === agentJournalItemKey(identity)).map((row) => row.body)
  expect(at(piHistoryEntryIdentity(FILE, 'a1'))).toEqual([])
  expect(at(live('tool:call-only-1'))).toMatchObject([
    { kind: 'tool-call', state: 'completed', output: { head: '/repo' } }
  ])
})
