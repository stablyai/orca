import { afterEach, describe, expect, it } from 'vitest'
import type { AgentJournalRenderItem } from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import { agentSessionConversationView } from '../../../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '../../../../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import { setStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  decodeWorkerOutputCursor,
  encodeWorkerOutputCursor
} from '../../../../orchestration/workers/transcripts/worker-output-cursor'
import { readStructuredToolCalls } from '../worker/observation/worker-tool-outcomes'
import { readStructuredWorkerJournal } from './orchestration-structured-worker-lifecycle'

const SESSION_ID = 'session-tail-1'
const DISPATCH_ID = 'disp-tail-1'
const IDENTITY = {
  sessionId: SESSION_ID,
  processIncarnation: `structured:${SESSION_ID}`,
  paneKey: `structured-agent-session-${SESSION_ID}:11111111-1111-4111-a111-111111111111`
}

function journalMessage(
  index: number,
  text = `step-${index}`,
  revision = 1
): AgentJournalRenderItem {
  return {
    itemId: `i${index}`,
    revision,
    sequence: index,
    observedAt: index + 1,
    body: {
      kind: 'message',
      role: 'assistant',
      blocks: [{ type: 'text', text }]
    }
  }
}

function messageTexts(messages: readonly NativeChatMessage[]): string[] {
  return messages.map((message) =>
    message.blocks[0]?.type === 'text' ? message.blocks[0].text : ''
  )
}

function installJournalHost(state: { items: AgentJournalRenderItem[]; hasOlder?: boolean }) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: journal read only uses conversation lookup and history tail page.
  setStructuredAgentSessionHost({
    deps: {
      store: {
        getConversation: () =>
          agentSessionConversationView(
            agentSessionRecordFixture(agentSessionLeaseFixture({ sessionId: SESSION_ID }))
          )
      }
    },
    journalReads: async () => ({ canonicalItemIds: async () => [] }),
    history: async () => ({
      ok: true,
      page: { items: state.items, hasOlder: state.hasOlder ?? false }
    })
  } as never)
}

afterEach(() => {
  setStructuredAgentSessionHost(null)
})

const TASK = { id: DISPATCH_ID, run_id: 'run', task_id: 'task' }

function taskMessage(): AgentJournalRenderItem {
  return {
    ...journalMessage(1),
    body: {
      kind: 'message',
      role: 'user',
      blocks: [],
      from: {
        kind: 'agent',
        senders: [],
        orchestration: {
          message: 'task',
          dispatchId: DISPATCH_ID,
          taskId: 'task',
          runId: 'run'
        }
      }
    }
  }
}

it('reports a gap when a turn ends without a tool result or history clips the tool name', async () => {
  const turn = { kind: 'turn', turnId: 'a', userItemId: 'i1' } as const
  const call = {
    ...journalMessage(3),
    turnScope: { kind: 'turn', turnItemId: 'i2' },
    body: { kind: 'tool-call', name: 'Write', state: 'running', input: {} }
  } as const
  const open = { ...journalMessage(2), body: { ...turn, state: 'running' } } as const
  const read = () => readStructuredToolCalls(SESSION_ID, TASK, false)
  installJournalHost({ items: [taskMessage(), open, call] })
  expect(await read()).toMatchObject({
    toolCallSummary: { coverage: 'complete', running: 1 },
    toolCalls: [{ tool_name: 'Write', status: 'running' }]
  })

  const closed = { ...journalMessage(2), body: { ...turn, state: 'completed' } } as const
  installJournalHost({ items: [taskMessage(), closed, call] })
  expect(await read()).toMatchObject({
    toolCallSummary: { coverage: 'partial', running: 0, interrupted: 0 },
    toolCalls: []
  })

  const clipped = {
    ...journalMessage(4),
    turnScope: call.turnScope,
    shortened: true,
    body: { ...call.body, name: 'mcp__workspace__…' }
  } as const
  installJournalHost({ items: [taskMessage(), open, { ...call, shortened: true }, clipped] })
  expect(await read()).toMatchObject({
    toolCallSummary: { coverage: 'partial', running: 1 },
    toolCalls: [{ tool_name: 'Write', status: 'running' }]
  })
})

it('keeps a later human turn and an unverified end out of the dispatch retry evidence', async () => {
  const write = {
    kind: 'tool-call',
    name: 'Write',
    callId: 'same',
    input: { path: 'private' }
  } as const
  const scope = { kind: 'turn', turnItemId: 'i2' } as const
  const user = { kind: 'message', role: 'user' } as const
  installJournalHost({
    items: [
      taskMessage(),
      {
        ...journalMessage(2),
        body: { kind: 'turn', turnId: 'a', state: 'interrupted', userItemId: 'i1' }
      },
      {
        ...journalMessage(3),
        turnScope: scope,
        body: { ...write, state: 'failed', endedAs: 'interrupted' }
      },
      {
        ...journalMessage(4),
        turnScope: scope,
        body: { ...write, state: 'failed', endedAs: 'unverifiable' }
      },
      // A human can also steer the dispatch's own turn before opening a new one.
      { ...journalMessage(5), turnScope: scope, body: { ...user, blocks: [] } },
      {
        ...journalMessage(6),
        turnScope: scope,
        body: { ...write, state: 'failed', endedAs: 'interrupted' }
      },
      { ...journalMessage(7), body: { ...user, blocks: [] } },
      {
        ...journalMessage(8),
        body: { kind: 'turn', turnId: 'b', state: 'running', userItemId: 'i7' }
      },
      {
        ...journalMessage(9),
        turnScope: { kind: 'turn', turnItemId: 'i8' },
        body: { ...write, state: 'running' }
      }
    ]
  })
  const result = await readStructuredToolCalls(SESSION_ID, TASK, false)
  expect(result.toolCallSummary).toMatchObject({
    coverage: 'partial',
    completed: 0,
    failed: 0,
    running: 0,
    interrupted: 1
  })
  expect('toolCalls' in result && result.toolCalls).toEqual([
    { tool_name: 'Write', status: 'interrupted' }
  ])
})

describe('structured worker journal tailing and cursor continuation', () => {
  it('bounds an oversized cursorless tail newest-first while anchoring the cursor at EOF', async () => {
    const state = {
      items: Array.from({ length: 45 }, (_, index): AgentJournalRenderItem => ({
        itemId: `big-${index}`,
        revision: 1,
        sequence: index,
        observedAt: index + 1,
        body: {
          kind: 'message',
          role: 'assistant',
          blocks: Array.from({ length: 6 }, () => ({
            type: 'text' as const,
            text: index === 44 ? 'LATEST_RECOVERY' : '界'.repeat(1_200)
          }))
        }
      }))
    }
    installJournalHost(state)

    const initial = await readStructuredWorkerJournal({
      identity: IDENTITY,
      dispatchId: DISPATCH_ID,
      workerState: 'ready',
      liveness: 'live',
      agent: 'antigravity',
      limit: 40
    })

    expect(initial.transcript.messages.length).toBeLessThan(40)
    expect(messageTexts(initial.transcript.messages).at(-1)).toBe('LATEST_RECOVERY')
    expect(initial.transcript.limited).toBe(true)
    expect(initial.warnings).toContain('Transcript response was clipped to the wire-size limit.')
    expect(decodeWorkerOutputCursor(initial.cursor, DISPATCH_ID)).toMatchObject({ position: 45 })

    state.items.push(journalMessage(45, 'AFTER_RECOVERY'))
    const next = await readStructuredWorkerJournal({
      identity: IDENTITY,
      dispatchId: DISPATCH_ID,
      workerState: 'ready',
      liveness: 'live',
      agent: 'antigravity',
      cursor: initial.cursor
    })
    expect(messageTexts(next.transcript.messages)).toEqual(['AFTER_RECOVERY'])
  })

  it('continues cleanly from an empty journal cursor and rejects out-of-range or slid cursors', async () => {
    const state: { items: AgentJournalRenderItem[]; hasOlder: boolean } = {
      items: [],
      hasOlder: false
    }
    installJournalHost(state)

    const empty = await readStructuredWorkerJournal({
      identity: IDENTITY,
      dispatchId: DISPATCH_ID,
      workerState: 'ready',
      liveness: 'live',
      agent: 'antigravity'
    })
    expect(empty.transcript.messages).toEqual([])
    expect(decodeWorkerOutputCursor(empty.cursor, DISPATCH_ID)).toMatchObject({ position: 0 })

    state.items.push(journalMessage(0), journalMessage(1), journalMessage(2))
    const resumed = await readStructuredWorkerJournal({
      identity: IDENTITY,
      dispatchId: DISPATCH_ID,
      workerState: 'ready',
      liveness: 'live',
      agent: 'antigravity',
      cursor: empty.cursor,
      limit: 2
    })
    expect(messageTexts(resumed.transcript.messages)).toEqual(['step-0', 'step-1'])
    expect(resumed.transcript.limited).toBe(true)

    const rest = await readStructuredWorkerJournal({
      identity: IDENTITY,
      dispatchId: DISPATCH_ID,
      workerState: 'ready',
      liveness: 'live',
      agent: 'antigravity',
      cursor: resumed.cursor,
      limit: 2
    })
    expect(messageTexts(rest.transcript.messages)).toEqual(['step-2'])
    expect(rest.transcript.limited).toBe(false)

    // Window slid before the empty-start cursor could resume -> must report source_changed.
    state.hasOlder = true
    await expect(
      readStructuredWorkerJournal({
        identity: IDENTITY,
        dispatchId: DISPATCH_ID,
        workerState: 'ready',
        liveness: 'live',
        agent: 'antigravity',
        cursor: empty.cursor
      })
    ).rejects.toMatchObject({ code: 'source_changed' })

    // Cursor position beyond current message count -> must report source_changed.
    state.hasOlder = false
    const pastEnd = encodeWorkerOutputCursor(DISPATCH_ID, 'transcript', rest.sourceIdentity, 99)
    await expect(
      readStructuredWorkerJournal({
        identity: IDENTITY,
        dispatchId: DISPATCH_ID,
        workerState: 'ready',
        liveness: 'live',
        agent: 'antigravity',
        cursor: pastEnd
      })
    ).rejects.toMatchObject({ code: 'source_changed' })
  })
})
