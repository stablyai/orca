import { expect, it } from 'vitest'
import { agentJournalItemKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalMessageItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { createClaudeJournalTranslator } from './claude-structured-journal-translation'
import { claudeThinkingIdentity } from './claude-structured-item-translation'
import { keptClaudeSourceBlocks } from '../../relay/claude-kept-turn'
import { claudeTurnLifecycleIdentity } from '../turns/claude-turn-lifecycle-item'
import type { ClaudeJournalSnapshot } from '../../subagents/claude-subagent-journaled-identities'

const session = '584ed236-4030-4c59-b465-5c6c16668b6d'
let uuid = 0
const stream = (event: Record<string, unknown>) => ({
  type: 'stream_event',
  event,
  session_id: session,
  parent_tool_use_id: null,
  uuid: `stream-${uuid++}`
})
const final = (content: Record<string, unknown>) => ({
  type: 'assistant',
  message: { id: 'msg_gw_0', type: 'message', role: 'assistant', content: [content] },
  session_id: session,
  parent_tool_use_id: null,
  uuid: `final-${uuid++}`
})

// Recorded from Claude Code 2.1.332 behind a gateway that opens with a blank text block: the
// CLI streams that block but sends no final frame for it, so it must not claim the reply's.
it('keeps a gateway reply on one row when a blank text block streams first', () => {
  const rows = new Map<string, AgentJournalMessageItem>()
  const journal = createClaudeJournalTranslator({
    sink: {
      appendItem: (identity, body) => {
        if (body.kind === 'message') {
          rows.set(agentJournalItemKey(identity), body)
        }
      },
      appendTombstone: () => {},
      publish: () => {}
    }
  })
  for (const message of [
    stream({
      type: 'message_start',
      message: { id: 'msg_gw_0', type: 'message', role: 'assistant', content: [] }
    }),
    stream({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }),
    stream({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '\n\n' } }),
    stream({ type: 'content_block_stop', index: 0 }),
    stream({
      type: 'content_block_start',
      index: 1,
      content_block: { type: 'thinking', thinking: '', signature: '' }
    }),
    stream({
      type: 'content_block_delta',
      index: 1,
      delta: { type: 'thinking_delta', thinking: 'Let me think.' }
    }),
    final({ type: 'thinking', thinking: 'Let me think.', signature: 'sig' }),
    stream({ type: 'content_block_stop', index: 1 }),
    stream({ type: 'content_block_start', index: 2, content_block: { type: 'text', text: '' } }),
    stream({
      type: 'content_block_delta',
      index: 2,
      delta: { type: 'text_delta', text: 'Hello from the ' }
    }),
    stream({
      type: 'content_block_delta',
      index: 2,
      delta: { type: 'text_delta', text: 'gateway.' }
    }),
    final({ type: 'text', text: 'Hello from the gateway.' }),
    stream({ type: 'content_block_stop', index: 2 }),
    stream({ type: 'message_stop' })
  ]) {
    journal.handle({ type: 'message', sessionId: 'orca', observedAt: 1_000, message })
  }
  const replies = [...rows].filter(([, body]) => body.role === 'assistant')
  expect(replies).toEqual([
    [
      agentJournalItemKey({ provider: 'claude', sessionId: session, uuid: 'block:msg_gw_0:2' }),
      expect.objectContaining({ blocks: [{ type: 'text', text: 'Hello from the gateway.' }] })
    ]
  ])
})

// A gateway that answers every message with one id, `msg_gemini`.
const gatewayReply = (
  ids: { start: string; block: string; end: string },
  block: { type: 'text'; text: string } | { type: 'thinking'; thinking: string }
) => {
  const frame = (fields: Record<string, unknown>, uuid: string) => ({
    ...fields,
    session_id: session,
    parent_tool_use_id: null,
    uuid
  })
  const delta =
    block.type === 'text'
      ? { type: 'text_delta', text: block.text }
      : { type: 'thinking_delta', thinking: block.thinking }
  const message = { id: 'msg_gemini', type: 'message', role: 'assistant' }
  return [
    frame(
      {
        type: 'stream_event',
        event: { type: 'message_start', message: { ...message, content: [] } }
      },
      ids.start
    ),
    frame(
      {
        type: 'stream_event',
        event: {
          type: 'content_block_start',
          index: 0,
          content_block: { ...block, [block.type]: '' }
        }
      },
      ids.block
    ),
    frame(
      { type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta } },
      `${ids.block}-delta`
    ),
    frame({ type: 'assistant', message: { ...message, content: [block] } }, ids.end),
    frame(
      { type: 'stream_event', event: { type: 'content_block_stop', index: 0 } },
      `${ids.block}-stop`
    ),
    frame({ type: 'stream_event', event: { type: 'message_stop' } }, `${ids.end}-stop`)
  ]
}

const recordingJournal = () => {
  const rows = new Map<string, AgentJournalMessageItem>()
  const retired = new Set<string>()
  const journal = createClaudeJournalTranslator({
    sink: {
      appendItem: (identity, body) => {
        if (body.kind === 'message') {
          rows.set(agentJournalItemKey(identity), body)
        }
      },
      appendTombstone: (identity) => {
        retired.add(agentJournalItemKey(identity))
      },
      publish: () => {}
    }
  })
  const play = (messages: Record<string, unknown>[]) => {
    for (const message of messages) {
      journal.handle({ type: 'message', sessionId: 'orca', observedAt: 1_000, message })
    }
  }
  const shown = () => [...rows].filter(([key]) => !retired.has(key))
  return { play, shown, retired }
}
const claudeRow = (uuid: string) =>
  agentJournalItemKey({ provider: 'claude', sessionId: session, uuid })

it('keeps each reply of a gateway that reuses message ids on a row of its own', () => {
  const { play, shown, retired } = recordingJournal()
  play([
    ...gatewayReply(
      { start: 'start-1', block: 'block-1', end: 'final-1' },
      { type: 'text', text: 'First reply.' }
    ),
    ...gatewayReply(
      { start: 'start-2', block: 'block-2', end: 'final-2' },
      { type: 'text', text: 'Second reply.' }
    )
  ])
  // The first message under the id is still its own source block; the second opens it again.
  expect(shown()).toEqual([
    [
      claudeRow('block:msg_gemini:0'),
      expect.objectContaining({ blocks: [{ type: 'text', text: 'First reply.' }] })
    ],
    [
      claudeRow('final-2'),
      expect.objectContaining({ blocks: [{ type: 'text', text: 'Second reply.' }] })
    ]
  ])
  // The row the second reply streamed under is retired, so it does not show twice.
  expect(retired).toEqual(new Set([claudeRow('block-2')]))
})

it("ends a reused id's thinking on its final frame's thinking row", () => {
  const { play, shown, retired } = recordingJournal()
  play([
    ...gatewayReply(
      { start: 'start-1', block: 'block-1', end: 'final-1' },
      { type: 'thinking', thinking: 'First thought.' }
    ),
    ...gatewayReply(
      { start: 'start-2', block: 'block-2', end: 'final-2' },
      { type: 'thinking', thinking: 'Second thought.' }
    )
  ])
  expect(shown()).toEqual([
    [
      claudeRow('block:msg_gemini:0'),
      expect.objectContaining({
        role: 'reasoning',
        blocks: [{ type: 'text', text: 'First thought.' }]
      })
    ],
    [
      agentJournalItemKey(claudeThinkingIdentity(session, 'final-2')),
      expect.objectContaining({
        role: 'reasoning',
        blocks: [{ type: 'text', text: 'Second thought.' }]
      })
    ]
  ])
  expect(retired).toEqual(new Set([claudeRow('block-2')]))
})

// Across an app restart or kept reattach, saved `block:<id>:<index>` rows (root and subagent) stay
// protected from new messages, while a genuine unacked replay completes its unfollowed tail row.
it('protects prior-turn and completed kept-turn blocks while allowing compatible unacked replays', () => {
  const snapshot: ClaudeJournalSnapshot = {
    canonicalByToolUse: [
      ['launch-a', 'agent-a'],
      ['launch-b', 'agent-a']
    ],
    attemptByAgent: [],
    parents: [],
    backgrounds: [],
    subagents: [],
    savedSourceBlocks: [
      [session, 'msg_gemini'],
      [session, 'msg_unacked'],
      [session, 'msg_child']
    ],
    threadGoal: { goal: null, row: null }
  }
  const run = (keptTurnId?: string) => {
    const rows = new Map<string, AgentJournalMessageItem>()
    const retired = new Set<string>()
    const journal = createClaudeJournalTranslator({
      sink: {
        appendItem: (identity, body) => {
          if (body.kind === 'message') {
            rows.set(agentJournalItemKey(identity), body)
          }
        },
        appendTombstone: (identity) => {
          retired.add(agentJournalItemKey(identity))
        },
        publish: () => {},
        journalSnapshot: () => snapshot
      }
    })
    if (keptTurnId) {
      const turn = { sessionId: session, turnId: keptTurnId, startedAt: 1, userItemId: 'u2' }
      const turnItemId = agentJournalItemKey(claudeTurnLifecycleIdentity(session, keptTurnId))
      const sourceBlocks = keptClaudeSourceBlocks(
        [
          // Completed block sharing prefix with a later reply must NOT become eligible.
          {
            itemId: claudeRow('block:msg_gemini:0'),
            revision: 1,
            sequence: 1,
            observedAt: 1,
            turnScope: { kind: 'turn', turnItemId },
            body: {
              kind: 'message',
              role: 'assistant',
              blocks: [{ type: 'text', text: 'New turn-2' }]
            }
          },
          // Unfollowed running root block IS eligible for in-place unacked replay.
          {
            itemId: claudeRow('block:msg_unacked:0'),
            revision: 1,
            sequence: 2,
            observedAt: 2,
            turnScope: { kind: 'turn', turnItemId },
            body: {
              kind: 'message',
              role: 'assistant',
              state: 'running',
              blocks: [{ type: 'text', text: 'Unacked' }]
            }
          },
          // Running subagent block owned by launch-a (cannot be claimed by launch-b).
          {
            itemId: claudeRow('block:msg_child:0'),
            revision: 1,
            sequence: 3,
            observedAt: 3,
            agentId: 'agent-a',
            providerParentRef: 'launch-a',
            body: {
              kind: 'message',
              role: 'assistant',
              state: 'running',
              blocks: [{ type: 'text', text: 'Child' }]
            }
          }
        ],
        turn
      )
      journal.adoptKept({
        turn,
        tools: [],
        backgroundTasks: [],
        subagentLaunches: new Map(),
        sourceBlocks
      })
    }
    return { journal, rows, retired }
  }

  // Cold resume: both root and subagent replies land on their own final frames, not saved blocks.
  const cold = run()
  const childFrames = gatewayReply(
    { start: 's-child', block: 'b-child', end: 'f-child' },
    { type: 'text', text: 'Child after restart.' }
  ).map((frame) => ({
    ...JSON.parse(JSON.stringify(frame).replaceAll('msg_gemini', 'msg_child')),
    parent_tool_use_id: 'call_sub'
  }))
  for (const message of [
    ...gatewayReply(
      { start: 's-cold', block: 'b-cold', end: 'f-cold' },
      { type: 'text', text: 'After restart.' }
    ),
    ...childFrames
  ]) {
    cold.journal.handle({ type: 'message', sessionId: 'orca', observedAt: 2_000, message })
  }
  expect([...cold.rows].filter(([key]) => !cold.retired.has(key))).toEqual([
    [
      claudeRow('f-cold'),
      expect.objectContaining({ blocks: [{ type: 'text', text: 'After restart.' }] })
    ],
    [
      claudeRow('f-child'),
      expect.objectContaining({ blocks: [{ type: 'text', text: 'Child after restart.' }] })
    ]
  ])

  // Kept reattach on turn-2: compatible unacked replay revises `block:msg_unacked:0`, while a new
  // response reusing `msg_gemini` inside turn-2 and a sibling subagent `launch-b` sharing
  // `msg_child`'s prefix cannot overwrite saved source blocks.
  const kept = run('turn-2')
  const unackedFrames = gatewayReply(
    { start: 's-u', block: 'b-u', end: 'f-u' },
    { type: 'text', text: 'Unacked replay.' }
  ).map((frame) => JSON.parse(JSON.stringify(frame).replaceAll('msg_gemini', 'msg_unacked')))
  const siblingChildFrames = gatewayReply(
    { start: 's-sib', block: 'b-sib', end: 'f-sib' },
    { type: 'text', text: 'Child from sibling B.' }
  ).map((frame) => ({
    ...JSON.parse(JSON.stringify(frame).replaceAll('msg_gemini', 'msg_child')),
    parent_tool_use_id: 'launch-b'
  }))
  for (const message of [
    ...unackedFrames,
    ...gatewayReply(
      { start: 's-k', block: 'b-k', end: 'f-k' },
      { type: 'text', text: 'New turn-2 reply.' }
    ),
    ...siblingChildFrames
  ]) {
    kept.journal.handle({ type: 'message', sessionId: 'orca', observedAt: 2_000, message })
  }
  expect([...kept.rows].filter(([key]) => !kept.retired.has(key))).toEqual([
    [
      claudeRow('block:msg_unacked:0'),
      expect.objectContaining({ blocks: [{ type: 'text', text: 'Unacked replay.' }] })
    ],
    [
      claudeRow('f-k'),
      expect.objectContaining({ blocks: [{ type: 'text', text: 'New turn-2 reply.' }] })
    ],
    [
      claudeRow('f-sib'),
      expect.objectContaining({ blocks: [{ type: 'text', text: 'Child from sibling B.' }] })
    ]
  ])
})
