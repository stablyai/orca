import { describe, expect, it } from 'vitest'
import type {
  AgentJournalBoundedPayload,
  AgentJournalRenderItem,
  AgentJournalToolCallItem
} from '#shared/agent-session/journal/agent-session-journal-types'
import { journalItemRevisionValue } from './journal-item-fold'

const payload = (head: string): AgentJournalBoundedPayload => ({
  head,
  byteLength: head.length,
  digest: head,
  truncated: false
})

const toolCall = (
  body: Partial<AgentJournalToolCallItem>,
  fields: Partial<AgentJournalRenderItem> = {}
): AgentJournalRenderItem => ({
  itemId: 'orca:claude-tool:session:toolu_1',
  revision: 1,
  sequence: 3,
  observedAt: 1_000,
  ...fields,
  body: {
    kind: 'tool-call',
    name: 'Bash',
    input: { command: 'ls' },
    callId: 'toolu_1',
    state: 'running',
    ...body
  }
})

describe('journalItemRevisionValue tool-call completion', () => {
  it('stamps the revision time as completedAt when a running call ends', () => {
    // Why: the pause after a tool needs the host's end time, and observedAt keeps the call's start.
    const running = toolCall({}, { revision: 1, observedAt: 1_000 })
    const ended = toolCall(
      { state: 'completed', output: payload('ok') },
      { revision: 2, observedAt: 4_500, sequence: 9 }
    )
    const written = journalItemRevisionValue(running, ended, 4_500)
    expect(written.body).toMatchObject({
      state: 'completed',
      completedAt: 4_500,
      output: payload('ok')
    })
    expect(written.observedAt).toBe(1_000)
    expect(written.sequence).toBe(3)
  })

  it('uses the host write time when the revision backdates observedAt to the call start', () => {
    // Why: Codex writes a completed item with observedAt = startedAt, so observedAt is not the end.
    const running = toolCall({}, { revision: 1, observedAt: 1_000 })
    const ended = toolCall(
      { state: 'completed', output: payload('ok') },
      { revision: 2, observedAt: 1_000 }
    )
    const written = journalItemRevisionValue(running, ended, 61_000)
    expect(written.body).toMatchObject({ completedAt: 61_000 })
    expect(written.observedAt).toBe(1_000)
  })

  it('stamps nothing when the write time is unknown, as after crash recovery', () => {
    const running = toolCall({}, { revision: 1, observedAt: 1_000 })
    const ended = toolCall(
      { state: 'failed', endedAs: 'interrupted' },
      { revision: 2, observedAt: 1_000 }
    )
    expect('completedAt' in journalItemRevisionValue(running, ended, null).body).toBe(false)
  })

  it('stamps a failed call the same way', () => {
    const running = toolCall({})
    const failed = toolCall(
      { state: 'failed', endedAs: 'interrupted' },
      { revision: 2, observedAt: 4_500 }
    )
    expect(journalItemRevisionValue(running, failed, 4_500).body).toMatchObject({
      state: 'failed',
      completedAt: 4_500
    })
  })

  it('does not stamp a revision that leaves the call running', () => {
    const running = toolCall({})
    const next = toolCall({ output: payload('partial') }, { revision: 2, observedAt: 4_500 })
    const written = journalItemRevisionValue(running, next)
    expect(written.body).toMatchObject({ state: 'running', output: payload('partial') })
    expect('completedAt' in written.body).toBe(false)
  })

  it('keeps the first end time on a later revision of an ended call', () => {
    const ended = toolCall(
      { state: 'completed', completedAt: 4_500 },
      { revision: 2, observedAt: 1_000 }
    )
    const later = toolCall(
      { state: 'completed', output: payload('full') },
      { revision: 3, observedAt: 9_000 }
    )
    const written = journalItemRevisionValue(ended, later)
    expect(written.body).toMatchObject({ completedAt: 4_500, output: payload('full') })
  })

  it('stamps nothing when the writer passes no end time', () => {
    // Why: in-memory replay, fork staging and context replacement cannot know when the call ended.
    const running = toolCall({}, { revision: 1, observedAt: 1_000 })
    const ended = toolCall(
      { state: 'completed', output: payload('ok') },
      { revision: 2, observedAt: 61_000 }
    )
    expect('completedAt' in journalItemRevisionValue(running, ended).body).toBe(false)
  })

  it('leaves a call that was already settled when first written unanchored', () => {
    // Why: history entries carry no live end; inventing one would misplace their pause.
    const history = toolCall({ state: 'completed' }, { revision: 1, observedAt: 1_000 })
    const later = toolCall(
      { state: 'completed', output: payload('x') },
      { revision: 2, observedAt: 9_000 }
    )
    const written = journalItemRevisionValue(history, later)
    expect('completedAt' in written.body).toBe(false)
  })
})
