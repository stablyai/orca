// #52979 leftover: the launch call's journal row can sort AFTER the child's first row.
//
// A tool-call is journaled when it starts and rewritten when it ends, and every write advances
// `sequence`, so the surviving row of the call can land after the subagent's first row. The
// reader used to scan only backward from that row, which missed the assignment.
//
// Ordering here is built with the product's own `compareAgentJournalItems`, so the sequence the
// reader sees is the one the renderer sorts by.
import { describe, expect, it } from 'vitest'
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem
} from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { compareAgentJournalItems } from '../../../../../shared/agent-session/journal/agent-session-journal-position'
import type { NativeChatMessage } from '../../../../../shared/native-chat/native-chat-types'
import { nativeChatSubagentHandoff } from './native-chat-subagent-handoff'

type Row = {
  itemId: string
  /** The journal `sequence` the row was written with; later writes get a larger value. */
  sequence: number
  body: AgentJournalItemBody
  agentId?: string
  parentAgentId?: string
  providerParentRef?: string
  producerKind?: 'agent' | 'background'
  attempt?: number
}

const materialize = (entry: Row): AgentJournalRenderItem => ({
  itemId: entry.itemId,
  sequence: entry.sequence,
  revision: 1,
  observedAt: entry.sequence,
  body: entry.body,
  ...(entry.agentId === undefined ? {} : { agentId: entry.agentId }),
  ...(entry.parentAgentId === undefined ? {} : { parentAgentId: entry.parentAgentId }),
  ...(entry.providerParentRef === undefined ? {} : { providerParentRef: entry.providerParentRef }),
  ...(entry.producerKind === undefined ? {} : { producerKind: entry.producerKind }),
  ...(entry.attempt === undefined ? {} : { attempt: entry.attempt })
})

/** The item array as the renderer receives it: ordered by the product's journal comparator. */
const journal = (rows: readonly Row[]): AgentJournalRenderItem[] =>
  rows.map(materialize).sort(compareAgentJournalItems)

const launchCall = (
  sequence: number,
  prompt: string | null,
  options: { callId?: string; owner?: string; itemId?: string } = {}
): Row => ({
  itemId: options.itemId ?? `launch-call-${sequence}`,
  sequence,
  ...(options.owner === undefined ? {} : { agentId: options.owner }),
  body: {
    kind: 'tool-call',
    name: 'Agent',
    callId: options.callId ?? 'launch',
    // `null` stands for a call whose input carries no usable prompt.
    input: prompt === null ? {} : { prompt },
    state: 'completed'
  }
})

const childFirstRow = (
  sequence: number,
  parentRef: string,
  options: { attempt?: number; parent?: string } = {}
): Row => ({
  itemId: 'child-first',
  sequence,
  agentId: 'child',
  producerKind: 'agent',
  providerParentRef: parentRef,
  ...(options.attempt === undefined ? {} : { attempt: options.attempt }),
  ...(options.parent === undefined ? {} : { parentAgentId: options.parent }),
  body: { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'first run' }] }
})

const rosterRow = (sequence: number): Row => ({
  itemId: 'roster',
  sequence,
  body: {
    kind: 'message',
    role: 'system',
    blocks: [
      {
        type: 'subagent',
        id: 'child',
        label: 'Reviewer',
        state: 'completed',
        groupId: 'g',
        run: 'resume'
      }
    ]
  }
})

const resumedConversation: readonly NativeChatMessage[] = [
  {
    id: 'resume-parent',
    role: 'assistant',
    source: 'transcript',
    timestamp: 100,
    blocks: [
      {
        type: 'tool-call',
        callId: 'resume',
        state: 'completed',
        name: 'SendMessage',
        input: { to: 'child', message: 'A follow-up' }
      },
      { type: 'tool-result', callId: 'resume', output: 'Latest reply' }
    ]
  }
]

const read = (rows: readonly Row[]) =>
  nativeChatSubagentHandoff({
    agentId: 'child',
    journalItems: journal(rows),
    conversation: resumedConversation,
    subagentRows: new Map()
  })

describe('a launch call that sorts after the child row', () => {
  it('supplies the assignment when nothing before the child row matches', () => {
    expect(
      read([
        rosterRow(2),
        childFirstRow(3, 'launch'),
        launchCall(9, 'Review the initial assignment.')
      ])
    ).toEqual({ prompt: 'Review the initial assignment.', reply: 'Latest reply', error: null })
  })

  it('is ignored when a call before the child row already matched', () => {
    // The old reader stopped at the near call; the later duplicate must not override it.
    expect(
      read([
        launchCall(1, 'Assignment BEFORE'),
        rosterRow(2),
        childFirstRow(3, 'launch'),
        launchCall(9, 'Assignment AFTER')
      ]).prompt
    ).toBe('Assignment BEFORE')
  })

  it('does not rescue a near call that matched but carried no prompt', () => {
    // The original backward scan treated a prompt-less match as final; that stays true.
    expect(
      read([
        launchCall(1, 'Assignment EARLY'),
        launchCall(2, null),
        rosterRow(3),
        childFirstRow(4, 'launch'),
        launchCall(9, 'Assignment AFTER')
      ]).prompt
    ).toBeNull()
  })
})

describe('several calls before the child row keep the old precedence', () => {
  it('takes the nearest one, not the earliest', () => {
    expect(
      read([
        launchCall(1, 'Assignment EARLY'),
        launchCall(2, 'Assignment LATE'),
        rosterRow(3),
        childFirstRow(4, 'launch')
      ]).prompt
    ).toBe('Assignment LATE')
  })

  it('takes the nearest one even when the earliest has no prompt', () => {
    expect(
      read([
        launchCall(1, null),
        launchCall(2, 'Assignment LATE'),
        rosterRow(3),
        childFirstRow(4, 'launch')
      ]).prompt
    ).toBe('Assignment LATE')
  })
})

describe('calls that must not be treated as the launch call', () => {
  it('ignores a different callId', () => {
    expect(
      read([
        rosterRow(2),
        childFirstRow(3, 'launch'),
        launchCall(9, 'Wrong.', { callId: 'other-call' })
      ]).prompt
    ).toBeNull()
  })

  it('ignores a call owned by a different parent', () => {
    expect(
      read([
        rosterRow(2),
        childFirstRow(3, 'launch'),
        launchCall(9, 'Not mine.', { owner: 'other-parent' })
      ]).prompt
    ).toBeNull()
  })

  it('returns no prompt when the child row carries no providerParentRef', () => {
    const withoutRef: Row = {
      itemId: 'child-first',
      sequence: 3,
      agentId: 'child',
      producerKind: 'agent',
      body: { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'first run' }] }
    }
    expect(read([rosterRow(2), withoutRef, launchCall(9, 'Review.')]).prompt).toBeNull()
  })

  it('keeps the reply when the assignment cannot be resolved', () => {
    expect(
      read([rosterRow(2), childFirstRow(3, 'launch'), launchCall(9, 'Wrong.', { callId: 'x' })])
    ).toEqual({
      prompt: null,
      reply: 'Latest reply',
      error: null
    })
  })
})

describe('ambiguous calls after the child row', () => {
  it('returns nothing when two later calls carry different prompts', () => {
    // Two rows name the same run with different prompts; neither can be shown as the assignment.
    expect(
      read([
        rosterRow(2),
        childFirstRow(3, 'launch'),
        launchCall(9, 'First guess.'),
        launchCall(11, 'Second guess.')
      ]).prompt
    ).toBeNull()
  })

  it('returns nothing when two later calls carry the same prompt', () => {
    // Still ambiguous by identity, so the reader does not pick one even though the text agrees.
    expect(
      read([
        rosterRow(2),
        childFirstRow(3, 'launch'),
        launchCall(9, 'Same text.'),
        { ...launchCall(11, 'Same text.'), itemId: 'launch-call-dup' }
      ]).prompt
    ).toBeNull()
  })

  it('returns nothing when the only later call carries no prompt', () => {
    expect(read([rosterRow(2), childFirstRow(3, 'launch'), launchCall(9, null)]).prompt).toBeNull()
  })

  it('ignores a later row that is not the named call', () => {
    // A different callId and a different owner are not candidates, so the single real call wins.
    expect(
      read([
        rosterRow(2),
        childFirstRow(3, 'launch'),
        launchCall(7, 'Wrong id.', { callId: 'other-call' }),
        launchCall(9, 'The assignment.'),
        launchCall(11, 'Wrong owner.', { owner: 'other-parent' })
      ]).prompt
    ).toBe('The assignment.')
  })

  it('prefers a match before the child row over any number of later ones', () => {
    expect(
      read([
        launchCall(1, 'Before.'),
        rosterRow(2),
        childFirstRow(3, 'launch'),
        launchCall(9, 'After one.'),
        launchCall(11, 'After two.')
      ]).prompt
    ).toBe('Before.')
  })
})

describe('a subagent whose parent is not the session root', () => {
  it('finds a later call owned by its own parent', () => {
    expect(
      read([
        rosterRow(2),
        childFirstRow(3, 'launch', { parent: 'parent-x' }),
        launchCall(9, 'Parent X assignment.', { owner: 'parent-x' })
      ]).prompt
    ).toBe('Parent X assignment.')
  })

  it('still will not borrow another parent’s call', () => {
    expect(
      read([
        rosterRow(2),
        childFirstRow(3, 'launch', { parent: 'parent-x' }),
        launchCall(9, 'Parent Y assignment.', { owner: 'parent-y' })
      ]).prompt
    ).toBeNull()
  })
})

it('skips a later attempt when picking the first-run row', () => {
  expect(
    read([
      launchCall(1, 'Review the initial assignment.'),
      rosterRow(2),
      childFirstRow(3, 'launch', { attempt: 2 }),
      childFirstRow(6, 'launch')
    ]).prompt
  ).toBe('Review the initial assignment.')
})
