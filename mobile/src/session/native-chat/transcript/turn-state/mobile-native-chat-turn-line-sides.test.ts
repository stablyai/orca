import { expect, it } from 'vitest'
import type {
  NativeChatBackgroundTaskBlock,
  NativeChatMessage,
  NativeChatTextBlock
} from '#shared/native-chat/native-chat-types'
import { backgroundTaskJournalBody } from '#shared/native-chat/input/task-lists/native-chat-background-task-row'
import { mobileNativeChatTurnBars } from './mobile-native-chat-bot-turn-edges'
import { mobileNativeChatFoldBase, mobileNativeChatTurnFold } from './mobile-native-chat-turn-fold'
import { mobileNativeChatTurnLineSides } from './mobile-native-chat-turn-line-sides'

function failedTurnLine(notice: Partial<NativeChatTextBlock>) {
  const row = (
    id: string,
    role: NativeChatMessage['role'],
    block: Partial<NativeChatTextBlock>
  ) => ({
    id,
    role,
    timestamp: 1,
    source: 'transcript' as const,
    blocks: [{ type: 'text' as const, text: id, ...block }]
  })
  const rows: NativeChatMessage[] = [row('ask', 'user', {}), row('notice', 'system', notice)]
  const turnKeys = rows.map(() => 'ask')
  const base = mobileNativeChatFoldBase({
    rows,
    turnKeys,
    receipts: null,
    markerAnswers: undefined,
    stoppedTurnKeys: new Set(),
    botAnswers: false
  })
  const sides = mobileNativeChatTurnLineSides({
    turnBars: {
      bars: mobileNativeChatTurnBars(rows, turnKeys),
      quiet: null,
      active: null,
      activeTurnKey: null
    },
    completedByTurn: {
      ask: { startedAt: 1, thinking: false, workedSeconds: 0, verdict: 'failure' }
    },
    fold: mobileNativeChatTurnFold(rows, turnKeys, base, new Set(['ask']), new Set(), new Set()),
    wouldFoldRows: base.wouldFoldRows,
    expandedTurnKeys: new Set(),
    rows,
    foldRows: base.foldRows,
    turnKeys,
    undrawnRows: new Set(),
    liveReasoningId: undefined
  })
  return [...sides].map(([index, side]) => `${side} ${rows[index]!.id}`)
}

it('draws a failed turn’s line above the card that asks for a CLI update', () => {
  const failure = {
    kind: 'modelUnavailable',
    cliTooOld: { model: 'Opus 5.6', agent: 'claude', minVersion: '2.1.290' }
  } as const
  expect(failedTurnLine({ tone: 'error', failure })).toEqual(['below ask'])
  expect(failedTurnLine({ tone: 'warning', presentation: 'antigravity-outdated' })).toEqual([
    'below ask'
  ])
  // Orca's own copy, or one whose owner isn't known, draws no update card.
  const unowned = { kind: 'modelUnavailable', cliTooOld: { model: 'Opus 5.6' } } as const
  expect(failedTurnLine({ tone: 'error', failure: unowned })).toEqual(['below notice'])
  // Any other failure keeps its line underneath.
  expect(failedTurnLine({ tone: 'error', failure: { kind: 'providerUnavailable' } })).toEqual([
    'below notice'
  ])
})

it('folds answered failed commands on mobile while keeping finished workflows folding as before', () => {
  const task = (id: string, block: Partial<NativeChatBackgroundTaskBlock>): NativeChatMessage => {
    const full: NativeChatBackgroundTaskBlock = {
      type: 'background-task',
      taskId: id,
      kind: 'command',
      label: 'pnpm lint',
      state: 'done',
      ...block
    }
    return {
      id,
      role: 'system',
      timestamp: 10,
      source: 'transcript',
      blocks: backgroundTaskJournalBody(full).blocks
    }
  }
  const mixedDone: NativeChatMessage = {
    id: 'mixed-done',
    role: 'system',
    timestamp: 10,
    source: 'transcript',
    blocks: [
      {
        type: 'background-task',
        taskId: 'wf-2',
        kind: 'workflow',
        label: 'wf',
        state: 'done',
        settledAt: 20
      },
      {
        type: 'background-task',
        taskId: 'cmd-2',
        kind: 'command',
        label: 'pnpm lint',
        state: 'idle',
        settledAt: 20
      }
    ]
  }
  const rows: NativeChatMessage[] = [
    {
      id: 'ask',
      role: 'user',
      timestamp: 1,
      source: 'transcript',
      blocks: [{ type: 'text', text: 'Run' }]
    },
    task('done', { state: 'done', settledAt: 20 }),
    task('stopped', { state: 'idle', settledAt: 20 }),
    task('answered-fail', { state: 'blocked', settledAt: 20, error: 'exit 1' }),
    task('late-fail', { state: 'blocked', settledAt: 40, error: 'exit 1' }),
    task('running', { state: 'working' }),
    task('lost', { state: 'unverifiable', settledAt: 20 }),
    task('workflow', { kind: 'workflow', state: 'done', settledAt: 20 }),
    task('monitor', { kind: 'monitor', state: 'idle', settledAt: 20 }),
    mixedDone,
    {
      id: 'reply',
      role: 'assistant',
      timestamp: 30,
      source: 'transcript',
      blocks: [{ type: 'text', text: 'Done.' }]
    }
  ]
  const turnKeys = rows.map(() => 'ask')
  const base = mobileNativeChatFoldBase({
    rows,
    turnKeys,
    receipts: null,
    markerAnswers: undefined,
    stoppedTurnKeys: new Set(),
    botAnswers: false
  })
  const fold = mobileNativeChatTurnFold(
    rows,
    turnKeys,
    base,
    new Set(['ask']),
    new Set(),
    new Set()
  )
  expect(rows.filter((_, index) => !fold.foldedRows.has(index)).map(({ id }) => id)).toEqual([
    'ask',
    'late-fail',
    'running',
    'lost',
    'reply'
  ])
})
