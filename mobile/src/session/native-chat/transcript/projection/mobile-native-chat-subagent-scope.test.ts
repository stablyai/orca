import { describe, expect, it } from 'vitest'
import type { AgentJournalRenderItem } from '../../../../../../src/shared/agent-session/journal/agent-session-journal-types'
import type {
  NativeChatMessage,
  NativeChatSubagentEntry
} from '../../../../../../src/shared/native-chat/native-chat-types'
import type { NativeChatTurnJournal } from '../../../../../../src/shared/native-chat/transcript/turns/native-chat-turn-membership'
import { prepareNativeChatMessages } from '../../../../../../src/shared/native-chat/transcript/messages/native-chat-message-preparation'
import {
  mobileNativeChatChildRowGroups,
  mobileNativeChatChildTurnKeys,
  mobileNativeChatMessageAgentId,
  mobileNativeChatSubagentChain,
  mobileNativeChatSubagentEntries,
  mobileNativeChatSubagentHasDrawableRows,
  mobileNativeChatSubagentSheetMessages,
  projectMobileNativeChatChildRows
} from './mobile-native-chat-subagent-scope'

/** The production child pipeline: group by agent, then project with the shared turn keys. */
function projectChild(
  messages: readonly NativeChatMessage[],
  agentId: string,
  journal?: NativeChatTurnJournal | null
): NativeChatMessage[] {
  return projectMobileNativeChatChildRows(
    mobileNativeChatChildRowGroups(messages).get(agentId) ?? [],
    'claude',
    mobileNativeChatChildTurnKeys(messages, 'claude', journal)
  )
}

function rootRows(messages: readonly NativeChatMessage[]): NativeChatMessage[] {
  return messages.filter((row) => mobileNativeChatMessageAgentId(row) === null)
}

function message(
  id: string,
  role: NativeChatMessage['role'],
  text: string,
  extra: Partial<NativeChatMessage> = {}
): NativeChatMessage {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture; fields under test are set explicitly and extras override blocks.
  return {
    id,
    role,
    blocks: [{ type: 'text', text }],
    timestamp: null,
    source: 'transcript',
    ...extra
  } as NativeChatMessage
}

function fixture(): readonly NativeChatMessage[] {
  return [
    message('u1', 'user', 'Do the thing'),
    message('spawn', 'assistant', '', {
      blocks: [
        {
          type: 'subagent-group',
          groupId: 'turn-1',
          agents: [
            {
              id: 'child-1',
              label: 'Explore',
              state: 'working',
              agentType: 'explore'
            },
            {
              id: 'child-2',
              label: 'Review',
              state: 'completed'
            }
          ]
        }
      ]
    }),
    message('c1-ask', 'user', 'Look at src/', { agentId: 'child-1', producerKind: 'agent' }),
    message('c1-work', 'assistant', 'Reading files', {
      agentId: 'child-1',
      producerKind: 'agent'
    }),
    message('c2-ask', 'user', 'Check the diff', { agentId: 'child-2', producerKind: 'agent' }),
    message('c2-done', 'assistant', 'Looks good', { agentId: 'child-2', producerKind: 'agent' }),
    message('nested-ask', 'user', 'Nested task', {
      agentId: 'grandchild-1',
      parentAgentId: 'child-1',
      producerKind: 'agent'
    }),
    message('a1', 'assistant', 'All done')
  ]
}

describe('projectMobileNativeChatChildRows', () => {
  it('keeps the conversation root-only and each child in its own rows, in order', () => {
    const rows = fixture()
    const conversation = rootRows(rows)
    const childRows = new Map(
      ['child-1', 'child-2', 'grandchild-1'].map((agentId) => [
        agentId,
        projectChild(rows, agentId)
      ])
    )

    expect(conversation.map((row) => row.id)).toEqual(['u1', 'spawn', 'a1'])
    expect(childRows.get('child-1')?.map((row) => row.id)).toEqual(['c1-ask', 'c1-work'])
    expect(childRows.get('child-2')?.map((row) => row.id)).toEqual(['c2-ask', 'c2-done'])
    expect(childRows.get('grandchild-1')?.map((row) => row.id)).toEqual(['nested-ask'])
  })

  it('names every subagent the conversation names, and derives the spawn chain', () => {
    const rows = fixture()
    const conversation = rootRows(rows)
    const groups = mobileNativeChatChildRowGroups(rows)

    const entries = mobileNativeChatSubagentEntries(conversation, groups)
    expect(entries.get('child-1')).toMatchObject({ label: 'Explore', agentType: 'explore' })
    expect(entries.get('child-2')).toMatchObject({ label: 'Review' })
    expect(mobileNativeChatSubagentChain('grandchild-1', groups)).toEqual([
      'child-1',
      'grandchild-1'
    ])
    expect(mobileNativeChatSubagentChain('child-1', groups)).toEqual(['child-1'])
  })

  it('normalizes a child image turn the way the conversation does', () => {
    const source = (id: string, agentId?: string) =>
      message(id, 'user', '[Image: source: /tmp/shot.png]', agentId ? { agentId } : {})
    const child = projectChild([source('img-c', 'child-1')], 'child-1')
    const parent = prepareNativeChatMessages([source('img-p')], 'claude')

    expect(child[0]?.blocks).toEqual([{ type: 'image-ref', path: '/tmp/shot.png' }])
    expect(child[0]?.blocks).toEqual(parent[0]?.blocks)
  })

  it('counts only rows the sheet draws, or a retained reply on the entry', () => {
    const blank = message('r1', 'reasoning', '   ', { agentId: 'child-1' })
    const projected = projectChild([blank], 'child-1')
    const finished = {
      id: 'child-1',
      label: 'Explore',
      state: 'completed'
    } satisfies NativeChatSubagentEntry

    expect(mobileNativeChatSubagentHasDrawableRows(projected, finished)).toBe(false)
    expect(
      mobileNativeChatSubagentHasDrawableRows(projected, { ...finished, lastMessage: 'Found it' })
    ).toBe(true)
    expect(
      mobileNativeChatSubagentHasDrawableRows(projected, {
        ...finished,
        state: 'working',
        lastMessage: 'Found it'
      })
    ).toBe(false)
    expect(
      mobileNativeChatSubagentHasDrawableRows(
        [message('a', 'assistant', 'hello', { agentId: 'child-1' })],
        undefined
      )
    ).toBe(true)
  })

  it("draws a finished child's retained reply as its ending row when its rows draw nothing", () => {
    const projected = projectChild(
      [message('r1', 'reasoning', '   ', { agentId: 'child-1' })],
      'child-1'
    )
    const entry = (
      state: NativeChatSubagentEntry['state'],
      lastMessage?: string
    ): NativeChatSubagentEntry => ({ id: 'child-1', label: 'Explore', state, lastMessage })
    const cases = [
      entry('completed', 'Found it'),
      entry('failed', 'Crashed'),
      entry('completed'),
      entry('completed', '  '),
      entry('working', 'Found it'),
      undefined
    ]
    // The sheet draws something exactly when the child counts as drawable.
    for (const child of cases) {
      const sheet = mobileNativeChatSubagentSheetMessages('child-1', projected, child)
      expect(mobileNativeChatSubagentHasDrawableRows(sheet, undefined)).toBe(
        mobileNativeChatSubagentHasDrawableRows(projected, child)
      )
    }

    const done = mobileNativeChatSubagentSheetMessages(
      'child-1',
      projected,
      entry('completed', ' Found it ')
    )
    expect(done.at(-1)).toMatchObject({
      id: 'subagent-ending:child-1',
      role: 'assistant',
      blocks: [{ type: 'text', text: 'Found it' }]
    })
    const failed = mobileNativeChatSubagentSheetMessages(
      'child-1',
      projected,
      entry('failed', 'Crashed')
    )
    expect(failed.at(-1)).toMatchObject({
      role: 'system',
      blocks: [{ type: 'text', text: 'Crashed', tone: 'error' }]
    })
    // As on desktop: rows already ending with the reply add nothing; an unmatched reply or a failure is appended.
    const replied = [message('a', 'assistant', 'Found it, in  src/', { agentId: 'child-1' })]
    expect(
      mobileNativeChatSubagentSheetMessages('child-1', replied, entry('completed', 'Found it'))
    ).toBe(replied)
    const drawn = [message('a', 'assistant', 'hello', { agentId: 'child-1' })]
    expect(
      mobileNativeChatSubagentSheetMessages('child-1', drawn, entry('completed', 'Found it')).map(
        (row) => row.id
      )
    ).toEqual(['a', 'subagent-ending:child-1'])
    expect(
      mobileNativeChatSubagentSheetMessages('child-1', replied, entry('failed', 'Crashed')).at(-1)
    ).toMatchObject({ role: 'system', blocks: [{ type: 'text', text: 'Crashed', tone: 'error' }] })
  })

  it('splits a child fold at a parent turn the provider resumed on its own', () => {
    const rows = [
      message('u1', 'user', 'Go'),
      message('c-a', 'assistant', 'First reply', { agentId: 'child-1' }),
      message('r1', 'assistant', 'Woke up'),
      message('c-t', 'assistant', '', {
        agentId: 'child-1',
        blocks: [{ type: 'tool-call', callId: 'k1', name: 'Bash', input: {} }]
      })
    ]
    const item = (
      id: string,
      turn: string,
      body: AgentJournalRenderItem['body']
    ): AgentJournalRenderItem => ({
      itemId: id,
      sequence: 0,
      revision: 1,
      observedAt: 1,
      turnScope: { kind: 'turn', turnItemId: turn },
      body
    })
    const said = (text: string): AgentJournalRenderItem['body'] => ({
      kind: 'message',
      role: 'assistant',
      blocks: [{ type: 'text', text }]
    })
    const turn = (id: string, userItemId: string): AgentJournalRenderItem['body'] => ({
      kind: 'turn',
      turnId: id,
      state: 'completed',
      userItemId
    })
    const items = [
      item('u1', 'T1', { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Go' }] }),
      item('T1', 'T1', turn('t1', 'u1')),
      item('c-a', 'T1', said('First reply')),
      item('T2', 'T2', turn('t2', 'T2')),
      item('r1', 'T2', said('Woke up')),
      item('c-t', 'T2', said(''))
    ].map((entry, index) => ({ ...entry, sequence: index + 1 }))

    const projected = projectChild(rows, 'child-1', { items, submissions: [] })

    expect(projected.map((row) => [row.id, row.blocks.length])).toEqual([
      ['c-a', 1],
      ['c-t', 1]
    ])
  })
})
