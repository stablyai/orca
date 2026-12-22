import { describe, expect, it } from 'vitest'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import {
  nativeChatTurnFold,
  nativeChatTurnFoldRow
} from '../../../../../../src/shared/native-chat/transcript/folding/native-chat-turn-fold'
import { mobileNativeChatFoldedToolRows } from './mobile-native-chat-folded-tool-rows'
import { mobileNativeChatTurnSummaries } from './mobile-native-chat-turn-summary'

type Blocks = NativeChatMessage['blocks']
const message = (
  id: string,
  role: NativeChatMessage['role'],
  blocks: Blocks
): NativeChatMessage => ({
  id,
  role,
  blocks,
  timestamp: 1_000,
  source: 'transcript'
})
const bash = (callId: string, state: 'completed' | 'failed' = 'completed'): Blocks => [
  { type: 'tool-call', name: 'Bash', callId, input: { command: 'pnpm test' }, state },
  { type: 'tool-result', callId, output: 'out', isError: state === 'failed' }
]

function foldedToolRows(rows: NativeChatMessage[], expanded: ReadonlySet<string> = new Set()) {
  const turnKeys = rows.map(() => 'u1')
  const settled = new Set(['u1'])
  const fold = nativeChatTurnFold({
    rows: rows.map((row, index) => nativeChatTurnFoldRow(row, turnKeys[index], undefined)),
    settledTurnKeys: settled,
    expandedTurnKeys: expanded
  })
  const folded = mobileNativeChatFoldedToolRows(
    {
      rows,
      turnKeys,
      receipts: null,
      hidden: (index) => fold.foldedRows.has(index),
      workRuns: { heads: new Map() },
      turnLines: new Map([[0, 'below']]),
      fold
    },
    settled,
    expanded
  )
  return { fold, folded }
}

describe('mobileNativeChatFoldedToolRows', () => {
  const user = message('u1', 'user', [{ type: 'text', text: 'Run the tests' }])
  const answer = (steps: Blocks) =>
    message('a2', 'assistant', [{ type: 'text', text: 'All green.' }, ...steps])

  it('folds the kept answer steps only into a collapsed turn whose line already counts them', () => {
    const rows = [user, message('a1', 'assistant', bash('b1')), answer(bash('b2'))]
    const { fold, folded } = foldedToolRows(rows)
    expect([...fold.foldedRows]).toEqual([1])
    expect([...folded]).toEqual([2])
    expect(mobileNativeChatTurnSummaries(rows, ['u1', 'u1', 'u1']).get('u1')?.clauses).toEqual([
      { category: 'unknown', count: 2 }
    ])
    expect(foldedToolRows(rows, new Set(['u1'])).folded.size).toBe(0)
  })

  it('keeps a lone answer, a failed run and an ask drawn as they are', () => {
    expect(foldedToolRows([user, answer(bash('b2'))]).folded.size).toBe(0)
    const earlier = message('a1', 'assistant', bash('b1'))
    expect(foldedToolRows([user, earlier, answer(bash('b2', 'failed'))]).folded.size).toBe(0)
    const ask: Blocks = [
      { type: 'tool-call', name: 'AskUserQuestion', callId: 'q1', input: {}, state: 'completed' }
    ]
    expect(foldedToolRows([user, earlier, answer(ask)]).folded.size).toBe(0)
  })
})
