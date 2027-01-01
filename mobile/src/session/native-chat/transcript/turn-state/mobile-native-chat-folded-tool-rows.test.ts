import { describe, expect, it } from 'vitest'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import { mobileNativeChatRowGaps } from '../projection/mobile-native-chat-row-gaps'
import { mobileNativeChatTurnBars } from './mobile-native-chat-bot-turn-edges'
import { mobileNativeChatRowToolsFold } from './mobile-native-chat-folded-tool-rows'
import { mobileNativeChatFoldBase, mobileNativeChatTurnFold } from './mobile-native-chat-turn-fold'
import { mobileNativeChatTurnLineSides } from './mobile-native-chat-turn-line-sides'
import { mobileNativeChatTurnSummaries } from './mobile-native-chat-turn-summary'

type Blocks = NativeChatMessage['blocks']
const message = (
  id: string,
  role: NativeChatMessage['role'],
  blocks: Blocks,
  extra?: Partial<NativeChatMessage>
): NativeChatMessage => ({
  id,
  role,
  blocks,
  timestamp: 1_000,
  source: 'transcript',
  ...extra
})
const bash = (
  callId: string,
  outcome: 'completed' | 'failed' | 'interrupted' | 'running' = 'completed'
): Blocks => [
  {
    type: 'tool-call',
    name: 'Bash',
    callId,
    input: { command: 'pnpm test' },
    state: outcome === 'interrupted' ? 'failed' : outcome,
    ...(outcome === 'interrupted' ? { endedAs: 'interrupted' as const } : {})
  },
  ...(outcome === 'running'
    ? []
    : [{ type: 'tool-result' as const, callId, output: 'out', isError: outcome === 'failed' }])
]

function projectRows(
  rows: NativeChatMessage[],
  {
    turnKeys = rows.map(() => 'u1'),
    expanded = new Set<string>(),
    keptOpen = new Set<string>(),
    quietTurns,
    workRunHeads = new Map<number, readonly NativeChatMessage[]>()
  }: {
    turnKeys?: readonly (string | undefined)[]
    expanded?: ReadonlySet<string>
    keptOpen?: ReadonlySet<string>
    quietTurns?: ReadonlySet<string>
    workRunHeads?: ReadonlyMap<number, readonly NativeChatMessage[]>
  } = {}
) {
  const settled = new Set(turnKeys.filter((key): key is string => key !== undefined))
  const bars = mobileNativeChatTurnBars(rows, turnKeys)
  const foldBase = mobileNativeChatFoldBase({
    rows,
    turnKeys,
    receipts: null,
    markerAnswers: undefined,
    stoppedTurnKeys: new Set(),
    botAnswers: false
  })
  const fold = mobileNativeChatTurnFold(rows, turnKeys, foldBase, settled, expanded, keptOpen)
  const completedByTurn = Object.fromEntries(
    [...settled].map((key) => [key, { startedAt: 1_000, thinking: false, workedSeconds: 12 }])
  )
  const turnLines = mobileNativeChatTurnLineSides({
    turnBars: {
      bars,
      quiet: quietTurns ? { ids: new Set(), turns: quietTurns } : null,
      active: null,
      activeTurnKey: null
    },
    completedByTurn,
    fold,
    wouldFoldRows: foldBase.wouldFoldRows,
    expandedTurnKeys: keptOpen.size > 0 ? new Set([...expanded, ...keptOpen]) : expanded,
    rows,
    foldRows: foldBase.foldRows,
    turnKeys,
    undrawnRows: new Set(),
    liveReasoningId: undefined,
    receipts: null,
    turnsContiguous: foldBase.turnsContiguous
  })
  const mayFoldTools = fold.foldableTurnKeys.size > 0 && turnLines.size > 0
  let shapeVisits = 0
  const gaps = mobileNativeChatRowGaps(
    rows.length,
    (index) => {
      shapeVisits += 1
      const row = rows[index]!
      const turnKey = turnKeys[index]
      const hidden = fold.foldedRows.has(index)
      const workRun = workRunHeads.get(index)
      return {
        message: row,
        turnKey,
        hidden,
        bar: turnLines.get(index),
        diff: false,
        receipt: false,
        workRun,
        toolsFolded:
          mayFoldTools &&
          !hidden &&
          row.role === 'assistant' &&
          turnKey !== undefined &&
          fold.foldableTurnKeys.has(turnKey) &&
          !expanded.has(turnKey) &&
          !keptOpen.has(turnKey) &&
          bars.has(turnKey) &&
          quietTurns?.has(turnKey) !== true &&
          mobileNativeChatRowToolsFold(row, workRun),
        actions: false,
        liveReasoning: false
      }
    },
    (index) => turnKeys[index] === rows[index]!.id
  )
  return { fold, turnLines, gaps, shapeVisits }
}

describe('mobileNativeChatRowToolsFold', () => {
  const user = message('u1', 'user', [{ type: 'text', text: 'Run the tests' }])
  const earlier = message('a1', 'assistant', bash('b1'))
  const answer = (steps: Blocks, extra?: Partial<NativeChatMessage>) =>
    message('a2', 'assistant', [{ type: 'text', text: 'All green.' }, ...steps], extra)

  it('folds the kept answer steps inside the single row-gap pass while the turn summary still counts them', () => {
    const rows = [user, earlier, answer(bash('b2'))]
    const { fold, gaps, shapeVisits } = projectRows(rows)
    expect(shapeVisits).toBe(rows.length)
    expect([...fold.foldedRows]).toEqual([1])
    expect([...gaps.toolsFolded]).toEqual([2])
    expect(gaps.bottoms.get(2)).toBe('prose')
    expect(
      mobileNativeChatTurnSummaries(rows, ['u1', 'u1', 'u1'], new Set(['u1'])).get('u1')?.clauses
    ).toEqual([{ category: 'unknown', count: 2 }])

    const expanded = projectRows(rows, { expanded: new Set(['u1']) })
    expect(expanded.gaps.toolsFolded.size).toBe(0)
    expect(expanded.gaps.bottoms.get(2)).toBe('line')
    expect(projectRows(rows, { keptOpen: new Set(['u1']) }).gaps.toolsFolded.size).toBe(0)
    expect(projectRows(rows, { quietTurns: new Set(['u1']) }).gaps.toolsFolded.size).toBe(0)
  })

  it('keeps lone answers, failures, asks, plans, MCP apps, viewed images, and non-assistant runs drawn', () => {
    expect(projectRows([user, answer(bash('b2'))]).gaps.toolsFolded.size).toBe(0)
    expect(projectRows([user, earlier, answer(bash('b2', 'failed'))]).gaps.toolsFolded.size).toBe(0)
    expect(
      projectRows([user, earlier, answer(bash('b2', 'interrupted'))]).gaps.toolsFolded.size
    ).toBe(0)
    expect(projectRows([user, earlier, answer(bash('b2', 'running'))]).gaps.toolsFolded.size).toBe(
      0
    )
    const ask: Blocks = [
      { type: 'tool-call', name: 'AskUserQuestion', callId: 'q1', input: {}, state: 'completed' }
    ]
    expect(projectRows([user, earlier, answer(ask)]).gaps.toolsFolded.size).toBe(0)
    const todo: Blocks = [
      { type: 'tool-call', name: 'TodoWrite', callId: 't1', input: {}, state: 'completed' },
      { type: 'tool-result', callId: 't1', output: 'ok' }
    ]
    expect(projectRows([user, earlier, answer(todo)]).gaps.toolsFolded.size).toBe(0)
    const mcpApp: Blocks = [
      {
        type: 'tool-call',
        name: 'show_app',
        callId: 'm1',
        input: {},
        state: 'completed',
        mcpApp: { server: 'demo', tool: 'show_app', resourceUri: 'ui://app', itemId: 'item-1' }
      },
      { type: 'tool-result', callId: 'm1', output: 'ok' }
    ]
    expect(projectRows([user, earlier, answer(mcpApp)]).gaps.toolsFolded.size).toBe(0)
    const viewedImage: Blocks = [
      {
        type: 'tool-call',
        name: 'Read',
        callId: 'i1',
        input: { file_path: '/work/shot.png' },
        readImagePaths: ['/work/shot.png'],
        state: 'completed'
      },
      { type: 'tool-result', callId: 'i1', output: 'ok' }
    ]
    expect(projectRows([user, earlier, answer(viewedImage)]).gaps.toolsFolded.size).toBe(0)
    const subagent: Blocks = [
      {
        type: 'subagent-group',
        groupId: 'g1',
        agents: [{ id: 's1', label: 'Worker', state: 'working' }]
      },
      ...bash('b2')
    ]
    expect(projectRows([user, earlier, answer(subagent)]).gaps.toolsFolded.size).toBe(0)
    expect(
      projectRows([user, earlier, answer(bash('b2'), { agentStart: true })]).gaps.toolsFolded.size
    ).toBe(0)
    const thought = message('r1', 'reasoning', [{ type: 'text', text: 'Checking' }])
    const plainAnswer = answer(bash('b2'))
    expect(
      projectRows([user, earlier, plainAnswer], {
        workRunHeads: new Map([[2, [plainAnswer, thought]]])
      }).gaps.toolsFolded.size
    ).toBe(0)
  })

  it('uses a single gap pass with no folded-tool set allocation when kept answers have only prose', () => {
    const rows: NativeChatMessage[] = []
    const turnKeys: string[] = []
    for (let turn = 0; turn < 10; turn += 1) {
      const key = `u-${turn}`
      rows.push(message(key, 'user', [{ type: 'text', text: `Prompt ${turn}` }]))
      turnKeys.push(key)
      for (let step = 0; step < 10; step += 1) {
        rows.push(message(`t-${turn}-${step}`, 'assistant', bash(`c-${turn}-${step}`)))
        turnKeys.push(key)
      }
      rows.push(message(`a-${turn}`, 'assistant', [{ type: 'text', text: `Answer ${turn}.` }]))
      turnKeys.push(key)
    }
    const first = projectRows(rows, { turnKeys })
    const second = projectRows(rows, { turnKeys })
    expect(first.shapeVisits).toBe(rows.length)
    expect(first.gaps.toolsFolded.size).toBe(0)
    expect(second.gaps.toolsFolded).toBe(first.gaps.toolsFolded)
  })
})
