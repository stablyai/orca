import { useMemo, useState } from 'react'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import type {
  NativeChatBlock,
  NativeChatMessage
} from '../../../../../../shared/native-chat/native-chat-types'
import type { NativeChatTranscriptRowContext } from '../../messages/rows/NativeChatTranscriptRow'
import { buildNativeChatTranscriptSlots } from '../../conversation/slots/native-chat-transcript-slots'
import { NativeChatTranscriptRowStack } from './NativeChatTranscriptItems'
import { workerDockFixturePane } from '../../tools/tasks/dock/worker-dock-pane-fixture'
import {
  RealComposer,
  Tray,
  goal,
  many,
  running
} from '../../tools/tasks/dock/worker-dock-stack-fixture'

const start = Date.parse('2026-12-04T15:14:00Z')
let clock = start
const row = (
  id: string,
  role: NativeChatMessage['role'],
  blocks: NativeChatBlock[]
): NativeChatMessage => ({
  id,
  role,
  timestamp: (clock += 30_000),
  source: 'transcript',
  blocks
})
const text = (value: string): NativeChatBlock => ({ type: 'text', text: value })

const subagents: NativeChatBlock = {
  type: 'subagent-group',
  groupId: 'spawn',
  agents: [
    {
      id: 'a1',
      label: 'Review the parser change',
      state: 'completed',
      tokens: 61_000,
      startedAt: start,
      settledAt: start + 224_000
    },
    {
      id: 'a2',
      label: 'Check the narrow layout',
      state: 'completed',
      tokens: 53_200,
      startedAt: start + 2_000,
      settledAt: start + 180_000
    }
  ]
}

const tasks: NativeChatBlock[] = [
  {
    type: 'background-task',
    taskId: 'bg-1',
    parentToolUseId: 'toolu_1',
    kind: 'command',
    label: 'Rerun the changed-files gate with a longer limit',
    state: 'blocked',
    startedAt: start + 300_000,
    settledAt: start + 345_000,
    summary:
      'Background command "Rerun the changed-files gate with a longer limit" failed with exit code 143',
    outputFile: '/tmp/example-task-output/changed-files-gate-rerun.log'
  },
  {
    type: 'background-task',
    taskId: 'bg-2',
    parentToolUseId: 'toolu_2',
    kind: 'command',
    label: 'Run the changed-files gate on the final change',
    state: 'working',
    startedAt: start + 350_000
  }
]

const toolCalls: NativeChatBlock[] = [
  { type: 'tool-call', name: 'Read', input: { file_path: 'src/parser/tokens.ts' } },
  { type: 'tool-call', name: 'Grep', input: { pattern: 'readToken', path: 'src/parser' } }
]

const messages: NativeChatMessage[] = [
  row('ask', 'user', [text('Review the parser change with two subagents, then run the gate.')]),
  row('spawn', 'assistant', [subagents]),
  row('reply-1', 'assistant', [
    text(
      'Both reviews are done and the fix is in. The first run of the repo gate is still going in the background, so I will rerun it once it finishes, then commit and open the PR.'
    )
  ]),
  row('wake', 'assistant', tasks),
  row('read', 'assistant', toolCalls),
  row('reply-2', 'assistant', [
    text(
      'The gate is running on the final change. Once it reports, I will commit, push and open the PR.'
    )
  ])
]
const turnKeys = ['ask', 'ask', 'ask', 'woken', 'woken', 'woken']

function slotsFor(expanded: ReadonlySet<string>) {
  return buildNativeChatTranscriptSlots({
    messages,
    turnKeys,
    liveTurnKey: undefined,
    receipts: new Map(),
    turnStatuses: {
      active: null,
      completedByTurn: {
        ask: { startedAt: start, thinking: false, workedSeconds: 251 },
        woken: { startedAt: start + 300_000, thinking: false, workedSeconds: 465 }
      }
    },
    turnDiffs: new Map(),
    expandedTurnKeys: expanded,
    isWorking: false,
    lifecycleWorking: false
  })
}

/** The transcript's rows; its "Worked for" bars open and close as a chat's do. */
function Rows({ expanded: initiallyExpanded }: { expanded: boolean }) {
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(
    () => new Set(initiallyExpanded ? ['woken'] : [])
  )
  const slots = useMemo(() => slotsFor(expanded), [expanded])
  const context = useMemo(
    (): NativeChatTranscriptRowContext => ({
      expandSignal: false,
      revealedDiff: null,
      taskListPredecessors: new Map(),
      expandedTurnIds: expanded,
      onToggleExpandedTurn: (turnKey) =>
        setExpanded((previous) => {
          const next = new Set(previous)
          if (!next.delete(turnKey)) {
            next.add(turnKey)
          }
          return next
        }),
      onScrollMessageToTop: () => {},
      readerAtEnd: () => true,
      onRevealDiff: () => {}
    }),
    [expanded]
  )
  return <NativeChatTranscriptRowStack slots={slots} context={context} />
}

function Transcript({ expanded }: { expanded: boolean }) {
  return (
    <div className="native-chat-appearance bg-chat-pane p-4">
      <Rows expanded={expanded} />
    </div>
  )
}

type DockScene = { island?: 'folded' | 'open' | 'many'; queued?: boolean; goal?: boolean }

/** The transcript's end in a chat pane, above the real message box and its neighbours. */
function dockScene(width: number, { island, queued = false, goal: withGoal = false }: DockScene) {
  return defineFixture({
    width,
    render: () =>
      workerDockFixturePane(
        island ? (
          <Tray open={island !== 'folded'} rows={island === 'many' ? many : running} />
        ) : null,
        queued ? 'queue' : undefined,
        {
          goal: withGoal ? goal : undefined,
          queued: 2,
          composer: <RealComposer />,
          transcriptEnd: <Rows expanded />
        }
      )
  })
}

/** A subagent summary, its reply, then a woken turn opened on its work rows and its reply. */
export const workedTurnOpen = defineFixture({
  width: 725,
  render: () => <Transcript expanded />
})

/** The same transcript with the woken turn folded behind its bar. */
export const workedTurnFolded = defineFixture({
  width: 725,
  render: () => <Transcript expanded={false} />
})

/** The open turn at a narrow width, where titles and statuses wrap. */
export const workedTurnNarrow = defineFixture({
  width: 340,
  render: () => <Transcript expanded />
})

/** Every neighbour on: the worker island folded, two queued messages and the goal banner. */
export const dockAll = dockScene(725, { island: 'folded', queued: true, goal: true })

/** The worker island open on 20 workers, at a narrow width. */
export const dockIslandMany = dockScene(340, { island: 'many' })

/** No neighbours: the transcript's end right above the message box. */
export const dockBare = dockScene(725, {})
