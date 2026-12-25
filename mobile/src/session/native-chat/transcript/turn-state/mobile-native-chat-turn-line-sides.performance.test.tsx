// Perf contract for STA-32719 (introduced by #77642): every streaming update rebuilt per-turn
// row-index arrays across the whole chat, scanned finished turns for background work, and folded
// the running turn (and expanded settled turns) a second time to place turn lines.
// Reverting the fix fails the exact fold and background-work scan ceilings at N=20 and 10N=200 turns.
import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import type * as TurnFoldModule from '../../../../../../src/shared/native-chat/transcript/folding/native-chat-turn-fold'
import type { NativeChatTurnStatus } from '../../../../../../src/shared/native-chat/transcript/turns/native-chat-turn-status'
import { mobileNativeChatTurnBars } from './mobile-native-chat-bot-turn-edges'
import type * as TurnSummaryModule from './mobile-native-chat-turn-summary'

const counts = {
  turnFoldCalls: 0,
  runsInBackgroundCalls: 0
}

vi.mock(
  '../../../../../../src/shared/native-chat/transcript/folding/native-chat-turn-fold',
  async (importOriginal) => {
    const actual = await importOriginal<typeof TurnFoldModule>()
    return {
      ...actual,
      nativeChatTurnFold: (...args: Parameters<typeof actual.nativeChatTurnFold>) => {
        counts.turnFoldCalls += 1
        return actual.nativeChatTurnFold(...args)
      }
    }
  }
)

vi.mock('./mobile-native-chat-turn-summary', async (importOriginal) => {
  const actual = await importOriginal<typeof TurnSummaryModule>()
  return {
    ...actual,
    mobileNativeChatRunsInBackground: (
      ...args: Parameters<typeof actual.mobileNativeChatRunsInBackground>
    ) => {
      counts.runsInBackgroundCalls += 1
      return actual.mobileNativeChatRunsInBackground(...args)
    }
  }
})

const { useMobileNativeChatTranscriptRows } =
  await import('./use-mobile-native-chat-transcript-rows')

const EMPTY_SET: ReadonlySet<number> = new Set()
const EMPTY_DIFFS: ReadonlyMap<string, unknown> = new Map()
const ACTIVE_STATUS: NativeChatTurnStatus = {
  startedAt: 100_000,
  workedSeconds: null,
  thinking: false
}

function userRow(id: string, text: string, timestamp: number): NativeChatMessage {
  return { id, role: 'user', blocks: [{ type: 'text', text }], timestamp, source: 'transcript' }
}

function assistantTextRow(id: string, text: string, timestamp: number): NativeChatMessage {
  return {
    id,
    role: 'assistant',
    blocks: [{ type: 'text', text }],
    timestamp,
    source: 'transcript'
  }
}

function assistantToolRow(id: string, callId: string, timestamp: number): NativeChatMessage {
  return {
    id,
    role: 'assistant',
    blocks: [
      {
        type: 'tool-call',
        name: 'Bash',
        callId,
        input: { command: `echo ${callId}` },
        state: 'completed'
      },
      { type: 'tool-result', callId, output: 'ok', isError: false }
    ],
    timestamp,
    source: 'transcript'
  }
}

function backgroundTaskRow(
  id: string,
  state: 'working' | 'done',
  timestamp: number
): NativeChatMessage {
  return {
    id,
    role: 'system',
    blocks: [{ type: 'background-task', taskId: id, kind: 'command', label: 'Build', state }],
    timestamp,
    source: 'transcript'
  }
}

type HarnessProps = {
  rows: readonly NativeChatMessage[]
  turnKeys: readonly (string | undefined)[]
  completedByTurn: Readonly<Record<string, NativeChatTurnStatus>>
  expandedTurnKeys: ReadonlySet<string>
  activeTurnKey: string
}

let tree: ReactTestRenderer | null = null
afterEach(() => {
  act(() => tree?.unmount())
  tree = null
  counts.turnFoldCalls = 0
  counts.runsInBackgroundCalls = 0
})

describe('mobile turn-line placement performance contract (STA-32719 / #77642)', () => {
  it('reuses settled turns and avoids second folding across 20 streaming updates at N=20 and 10N=200 turns', () => {
    for (const settledCount of [20, 200]) {
      const baseRows: NativeChatMessage[] = []
      const baseTurnKeys: (string | undefined)[] = []
      const completedByTurn: Record<string, NativeChatTurnStatus> = {}
      let ts = 1_000

      for (let turn = 0; turn < settledCount; turn += 1) {
        const key = `u-${turn}`
        completedByTurn[key] = {
          startedAt: ts,
          workedSeconds: 4,
          thinking: false,
          verdict: 'success'
        }
        baseRows.push(userRow(key, `Prompt ${turn}`, ts++))
        baseTurnKeys.push(key)
        // Make the first two turns foldable and expanded to ensure expanded settled turns do not re-fold.
        if (turn < 2) {
          baseRows.push(assistantToolRow(`t-${turn}`, `c-${turn}`, ts++))
          baseTurnKeys.push(key)
        }
        baseRows.push(assistantTextRow(`a-${turn}`, `Answer ${turn}`, ts++))
        baseTurnKeys.push(key)
      }

      const activeTurnKey = 'u-live'
      const liveUser = userRow(activeTurnKey, 'Live prompt', ts++)
      const liveIntro = assistantTextRow('a-live-intro', 'Checking...', ts++)
      const liveStep = assistantToolRow('t-live-0', 'c-live-0', ts++)
      const liveUserIndex = baseRows.length
      const liveStepIndex = baseRows.length + 2
      const turnKeys: (string | undefined)[] = [
        ...baseTurnKeys,
        activeTurnKey,
        activeTurnKey,
        activeTurnKey,
        activeTurnKey
      ]
      const expandedTurnKeys = new Set(['u-0', 'u-1'])

      let latest: ReturnType<typeof useMobileNativeChatTranscriptRows> | null = null
      function Harness(props: HarnessProps): null {
        const bars = mobileNativeChatTurnBars(props.rows, props.turnKeys)
        latest = useMobileNativeChatTranscriptRows({
          enabled: true,
          rows: props.rows,
          turnKeys: props.turnKeys,
          receipts: null,
          undrawnRows: EMPTY_SET,
          completedByTurn: props.completedByTurn,
          expandedTurnKeys: props.expandedTurnKeys,
          liveReasoningId: undefined,
          turnDiffs: EMPTY_DIFFS,
          turnBars: {
            bars,
            quiet: null,
            active: ACTIVE_STATUS,
            activeTurnKey: props.activeTurnKey
          },
          replyActionIndices: EMPTY_SET
        })
        return null
      }

      act(() => {
        tree = create(
          createElement(Harness, {
            rows: [
              ...baseRows,
              liveUser,
              liveIntro,
              liveStep,
              assistantTextRow('a-live', 'Token 0', ts)
            ],
            turnKeys,
            completedByTurn,
            expandedTurnKeys,
            activeTurnKey
          })
        )
      })

      expect(latest!.turnLines.get(0)).toBe('below')
      expect(latest!.turnLines.get(3)).toBe('below')
      expect(latest!.turnLines.get(liveUserIndex)).toBeUndefined()
      expect(latest!.turnLines.get(liveStepIndex)).toBe('above')

      counts.turnFoldCalls = 0
      counts.runsInBackgroundCalls = 0

      let lastRows: readonly NativeChatMessage[] = []
      for (let tick = 1; tick <= 20; tick += 1) {
        lastRows = [
          ...baseRows,
          liveUser,
          liveIntro,
          liveStep,
          assistantTextRow('a-live', `Token ${tick}`, ts + tick)
        ]
        act(() => {
          tree!.update(
            createElement(Harness, {
              rows: lastRows,
              turnKeys,
              completedByTurn,
              expandedTurnKeys,
              activeTurnKey
            })
          )
        })
      }

      // Before fix: 4 fold calls/update (80 total) and 2*(settledCount-2)*20 background scans (720 at N=20, 7,920 at 10N=200).
      expect(counts.turnFoldCalls).toBe(20)
      expect(counts.runsInBackgroundCalls).toBe(0)
      expect(latest!.turnLines.get(liveStepIndex)).toBe('above')

      // Toggling a settled turn open/closed with unchanged rows does not re-run nativeChatTurnFold.
      counts.turnFoldCalls = 0
      act(() => {
        tree!.update(
          createElement(Harness, {
            rows: lastRows,
            turnKeys,
            completedByTurn,
            expandedTurnKeys: new Set(['u-0']),
            activeTurnKey
          })
        )
      })
      expect(counts.turnFoldCalls).toBe(0)
      expect(latest!.turnLines.get(3)).toBe('below')

      act(() => tree?.unmount())
      tree = null
    }
  })

  it('invalidates a cached settled turn when its background task finishes or cross-turn told-by-steps changes, and does not re-fold a 50-step growing turn', () => {
    const settledUser = userRow('u-bg', 'Run build', 1_000)
    const settledIntro = assistantTextRow('a-bg-intro', 'Starting build.', 1_050)
    const workingTask = backgroundTaskRow('bg-1', 'working', 1_100)
    const settledAnswer = assistantTextRow('a-bg', 'Started build.', 1_200)
    const liveUser = userRow('u-live', 'Do work', 2_000)
    const completedByTurn: Record<string, NativeChatTurnStatus> = {
      'u-bg': { startedAt: 1_000, workedSeconds: 3, thinking: false, verdict: 'success' }
    }
    const emptyExpanded = new Set<string>()

    let latest: ReturnType<typeof useMobileNativeChatTranscriptRows> | null = null
    function Harness(props: HarnessProps): null {
      const bars = mobileNativeChatTurnBars(props.rows, props.turnKeys)
      latest = useMobileNativeChatTranscriptRows({
        enabled: true,
        rows: props.rows,
        turnKeys: props.turnKeys,
        receipts: null,
        undrawnRows: EMPTY_SET,
        completedByTurn: props.completedByTurn,
        expandedTurnKeys: props.expandedTurnKeys,
        liveReasoningId: undefined,
        turnDiffs: EMPTY_DIFFS,
        turnBars: {
          bars,
          quiet: null,
          active: ACTIVE_STATUS,
          activeTurnKey: props.activeTurnKey
        },
        replyActionIndices: EMPTY_SET
      })
      return null
    }

    const growingSteps: NativeChatMessage[] = []
    const growingKeys: string[] = []
    act(() => {
      tree = create(
        createElement(Harness, {
          rows: [settledUser, settledIntro, workingTask, settledAnswer, liveUser],
          turnKeys: ['u-bg', 'u-bg', 'u-bg', 'u-bg', 'u-live'],
          completedByTurn,
          expandedTurnKeys: emptyExpanded,
          activeTurnKey: 'u-live'
        })
      )
    })
    // Running background task stays out of the fold, placing u-bg's line above it after settledIntro.
    expect(latest!.turnLines.get(2)).toBe('above')
    expect(latest!.turnLines.get(0)).toBeUndefined()
    expect(latest!.turnLines.get(4)).toBe('below')

    counts.turnFoldCalls = 0
    counts.runsInBackgroundCalls = 0
    for (let step = 1; step <= 50; step += 1) {
      growingSteps.push(assistantToolRow(`live-step-${step}`, `live-c-${step}`, 2_000 + step))
      growingKeys.push('u-live')
      act(() => {
        tree!.update(
          createElement(Harness, {
            rows: [
              settledUser,
              settledIntro,
              workingTask,
              settledAnswer,
              liveUser,
              ...growingSteps
            ],
            turnKeys: ['u-bg', 'u-bg', 'u-bg', 'u-bg', 'u-live', ...growingKeys],
            completedByTurn,
            expandedTurnKeys: emptyExpanded,
            activeTurnKey: 'u-live'
          })
        )
      })
    }

    // Before fix: 150 fold calls (3 per step: chat fold + settled u-bg + running turn) and repeated background scans.
    // After fix: 1 fold call per step (0 extra folds in turn-line placement) and 1 background check on liveUser (cached thereafter).
    expect(counts.turnFoldCalls).toBe(50)
    expect(counts.runsInBackgroundCalls).toBe(1)
    expect(latest!.turnLines.get(2)).toBe('above')
    expect(latest!.turnLines.get(4)).toBe('below')

    // Once u-bg's background task finishes, u-bg folds settledIntro + doneTask and moves its line from row 2 to row 0.
    const doneTask = backgroundTaskRow('bg-1', 'done', 1_100)
    act(() => {
      tree!.update(
        createElement(Harness, {
          rows: [settledUser, settledIntro, doneTask, settledAnswer, liveUser, ...growingSteps],
          turnKeys: ['u-bg', 'u-bg', 'u-bg', 'u-bg', 'u-live', ...growingKeys],
          completedByTurn,
          expandedTurnKeys: emptyExpanded,
          activeTurnKey: 'u-live'
        })
      )
    })
    expect(latest!.fold.foldableTurnKeys.has('u-bg')).toBe(true)
    expect(latest!.turnLines.get(0)).toBe('below')
    expect(latest!.turnLines.has(2)).toBe(false)

    // Cross-turn told-by-steps invalidates a collapsed foldable turn's cache even when expandedTurnKeys keeps the same Set ref.
    const parentCallId = 'call-cross-turn'
    const linkedBg: NativeChatMessage = {
      id: 'bg-linked',
      role: 'system',
      blocks: [
        {
          type: 'background-task',
          taskId: 'bg-linked',
          parentToolUseId: parentCallId,
          kind: 'command',
          label: 'Build',
          state: 'working'
        }
      ],
      timestamp: 1_100,
      source: 'transcript'
    }
    const crossUser0 = userRow('u-cross-0', 'Turn 0', 1_000)
    const crossAskIntro: NativeChatMessage = {
      id: 'a-cross-0-ask',
      role: 'assistant',
      blocks: [
        { type: 'text', text: 'Should I proceed?' },
        {
          type: 'tool-call',
          name: 'AskUserQuestion',
          callId: 'ask-1',
          input: { questions: [] },
          state: 'completed'
        }
      ],
      timestamp: 1_050,
      source: 'transcript'
    }
    const crossTool0 = assistantToolRow('t-cross-0', 'c-cross-0', 1_150)
    const crossDone0 = assistantTextRow('a-cross-0-done', 'Done.', 1_200)
    const crossUser1 = userRow('u-cross-1', 'Turn 1', 2_000)
    const crossTool1 = assistantToolRow('t-cross-1', parentCallId, 2_100)
    const crossDone1 = assistantTextRow('a-cross-1-done', 'Launched.', 2_200)
    const crossKeys = [
      'u-cross-0',
      'u-cross-0',
      'u-cross-0',
      'u-cross-0',
      'u-cross-0',
      'u-cross-1',
      'u-cross-1',
      'u-cross-1'
    ]
    const sameExpandedSet = new Set(['u-cross-1'])
    const crossAskRows = [
      crossUser0,
      crossAskIntro,
      linkedBg,
      crossTool0,
      crossDone0,
      crossUser1,
      crossTool1,
      crossDone1
    ]
    act(() => {
      tree!.update(
        createElement(Harness, {
          rows: crossAskRows,
          turnKeys: crossKeys,
          completedByTurn: {
            'u-cross-0': { startedAt: 1_000, workedSeconds: 3, thinking: false, verdict: 'success' }
          },
          expandedTurnKeys: sameExpandedSet,
          activeTurnKey: 'u-cross-1'
        })
      )
    })
    // Before u-cross-1 settles, only crossTool0 (row 3) is folded -> line sits above row 3.
    expect(latest!.turnLines.get(3)).toBe('above')
    expect(latest!.turnLines.has(2)).toBe(false)

    // When u-cross-1 settles (with the SAME expandedTurnKeys Set reference), told-by-steps folds linkedBg (row 2) -> line moves above row 2.
    act(() => {
      tree!.update(
        createElement(Harness, {
          rows: crossAskRows,
          turnKeys: crossKeys,
          completedByTurn: {
            'u-cross-0': {
              startedAt: 1_000,
              workedSeconds: 3,
              thinking: false,
              verdict: 'success'
            },
            'u-cross-1': { startedAt: 2_000, workedSeconds: 2, thinking: false, verdict: 'success' }
          },
          expandedTurnKeys: sameExpandedSet,
          activeTurnKey: 'u-other'
        })
      )
    })
    expect(latest!.turnLines.get(2)).toBe('above')
    expect(latest!.turnLines.has(3)).toBe(false)
  })
})
