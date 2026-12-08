import { expect, it } from 'vitest'
import type { AgentSessionLatestTurn } from '../../../../../../shared/agent-session/agent-session-wire'
import type { AgentJournalRenderItem } from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import { selectObservedCodexTurnId } from './structured-attention-read-observation'

const completed: AgentSessionLatestTurn = {
  itemId: 'turn-row-a',
  observedAt: 1,
  turn: { turnId: 'local-a', providerTurnId: 'codex-a', state: 'completed' }
}
const reply: AgentJournalRenderItem = {
  itemId: 'reply-a',
  revision: 1,
  sequence: 2,
  observedAt: 2,
  turnScope: { kind: 'turn', turnItemId: 'turn-row-a' },
  body: { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'Done.' }] }
}
const turnRow: AgentJournalRenderItem = {
  itemId: 'turn-row-a',
  revision: 2,
  sequence: 1,
  observedAt: 1,
  body: { kind: 'turn', ...completed.turn }
}

it('acknowledges the scoped reply when its completed turn row has paged out', () => {
  expect(selectObservedCodexTurnId([reply], completed)).toBe('codex-a')
  const imageReply: AgentJournalRenderItem = {
    ...reply,
    body: { kind: 'message', role: 'assistant', blocks: [{ type: 'image-ref', path: 'chart.png' }] }
  }
  expect(selectObservedCodexTurnId([imageReply], completed)).toBe('codex-a')
})

it('waits for a loaded turn row to show completion even if the host already reports it', () => {
  const runningRow: AgentJournalRenderItem = {
    ...turnRow,
    revision: 1,
    body: { kind: 'turn', turnId: 'local-a', state: 'running' }
  }
  expect(selectObservedCodexTurnId([runningRow, reply], completed)).toBeUndefined()
  expect(selectObservedCodexTurnId([turnRow, reply], completed)).toBe('codex-a')
})

it('keeps a newer completed turn unread until its own reply is loaded', () => {
  const newer: AgentSessionLatestTurn = {
    itemId: 'turn-row-b',
    observedAt: 3,
    turn: { turnId: 'codex-b', state: 'completed' }
  }
  const childReply: AgentJournalRenderItem = {
    ...reply,
    itemId: 'child-reply',
    sequence: 4,
    agentId: 'child',
    turnScope: { kind: 'turn', turnItemId: 'turn-row-b' }
  }
  expect(selectObservedCodexTurnId([turnRow, reply, childReply], newer)).toBeUndefined()
})

it('requires a loaded turn record when the host omits its latest turn', () => {
  expect(selectObservedCodexTurnId([turnRow, reply], undefined)).toBe('codex-a')
  expect(selectObservedCodexTurnId([reply], undefined)).toBeUndefined()
  expect(selectObservedCodexTurnId([turnRow, reply], null)).toBeUndefined()
})
