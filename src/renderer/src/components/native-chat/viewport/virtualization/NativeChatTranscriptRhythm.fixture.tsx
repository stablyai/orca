import { defineFixture } from '../../../../component-fixtures/component-fixture'
import type {
  NativeChatBlock,
  NativeChatMessage
} from '../../../../../../shared/native-chat/native-chat-types'
import type { NativeChatTranscriptRowContext } from '../../messages/rows/NativeChatTranscriptRow'
import { buildNativeChatTranscriptSlots } from '../../conversation/slots/native-chat-transcript-slots'
import { NativeChatTranscriptRowStack } from './NativeChatTranscriptItems'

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

function slotsFor(expanded: boolean) {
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
    expandedTurnKeys: new Set(expanded ? ['woken'] : []),
    isWorking: false,
    lifecycleWorking: false
  })
}

const context = (expanded: boolean): NativeChatTranscriptRowContext => ({
  expandSignal: false,
  revealedDiff: null,
  taskListPredecessors: new Map(),
  expandedTurnIds: new Set(expanded ? ['woken'] : []),
  onToggleExpandedTurn: () => {},
  onScrollMessageToTop: () => {},
  readerAtEnd: () => true,
  onRevealDiff: () => {}
})

function Transcript({ expanded }: { expanded: boolean }) {
  return (
    <div className="native-chat-appearance bg-chat-pane p-4">
      <NativeChatTranscriptRowStack slots={slotsFor(expanded)} context={context(expanded)} />
    </div>
  )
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
