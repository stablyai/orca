import { useMemo, useState } from 'react'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import type {
  NativeChatBlock,
  NativeChatMessage
} from '../../../../../../shared/native-chat/native-chat-types'
import type { NativeChatTranscriptRowContext } from '../../messages/rows/NativeChatTranscriptRow'
import { buildNativeChatTranscriptSlots } from '../../conversation/slots/native-chat-transcript-slots'
import { NativeChatTranscriptRowStack } from './NativeChatTranscriptItems'
import { NativeChatTranscriptRow } from '../../messages/rows/NativeChatTranscriptRow'
import { workerDockFixturePane } from '../../tools/tasks/dock/worker-dock-pane-fixture'
import { NativeChatMessageList } from '../../NativeChatMessageList'
import type { NativeChatLiveSession } from '../../session/terminal/read/native-chat-live-session-contract'
import { createOrcaSessionId } from '#shared/agent-session/identity/orca-session-address'
import { AGENT_SESSION_REPLY_BOUNDARY_FRAME } from '#shared/agent-session/journal/agent-session-reply-boundary'
import {
  BOT_GROUP_TRANSCRIPT_COLUMN_CLASS,
  NATIVE_CHAT_APPEARANCE_ROOT_CLASS,
  nativeChatAppearanceStyle
} from '../../appearance/native-chat-appearance-style'
import { NativeChatTranscriptColumn } from '../../NativeChatTranscriptColumn'
import { MAX_NATIVE_CHAT_FONT_SIZE } from '../../../../../../shared/native-chat/settings/native-chat-appearance-settings'
import {
  NativeChatWorkerChipHost,
  NativeChatWorkerChipSlot,
  WorkerChipPortal
} from '../../tools/tasks/dock/worker-chip-slot'
import { NativeChatWorkerDockFrame } from '../../tools/tasks/dock/NativeChatWorkerDockFrame'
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
  row('spawn', 'system', [subagents]),
  row('reply-1', 'assistant', [
    text(
      'Both reviews are done and the fix is in. The first run of the repo gate is still going in the background, so I will rerun it once it finishes, then commit and open the PR.'
    )
  ]),
  row('wake', 'system', tasks),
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

// The chat's real message list with the real worker pill, ending on a turn whose subagent summary
// opens: a reader at the end must stay there, its last reply clear of the pill.
const listMessages: NativeChatMessage[] = [
  ...Array.from({ length: 6 }, (_, index) => [
    row(`earlier-ask-${index}`, 'user', [text(`Check step ${index + 1} of the parser change.`)]),
    row(`earlier-reply-${index}`, 'assistant', [
      text(`Step ${index + 1} is done; the parser keeps its tokens in order.`)
    ])
  ]).flat(),
  row('list-ask', 'user', [text('Review the parser change with two subagents.')]),
  row('list-spawn', 'system', [subagents]),
  row('list-reply', 'assistant', [
    text(
      'Both reviews are back. The parser change is correct, and the empty-input case now has a test. The narrow layout truncates titles before statuses, which reads well at 340px. The gate is running on the final change. Once it reports, I will commit, push and open the PR.'
    )
  ])
]

function RealList({
  rows = listMessages,
  height = 480
}: {
  rows?: NativeChatMessage[]
  height?: number
}) {
  const session: NativeChatLiveSession = {
    agent: 'claude',
    sessionId: 'rhythm-list',
    status: 'ready',
    readPhase: 'ready',
    hasMore: false,
    loadingEarlier: false,
    olderHistoryGeneration: 0,
    loadEarlier: async () => 'applied',
    messages: rows
  }
  const theme = document.documentElement.classList.contains('dark') ? 'dark' : 'light'
  return (
    <div
      data-native-chat-root=""
      data-fixture-real-list=""
      className={`${NATIVE_CHAT_APPEARANCE_ROOT_CLASS} flex flex-col`}
      style={{ ...nativeChatAppearanceStyle({ theme }), height }}
    >
      <NativeChatWorkerChipHost
        chip={
          <WorkerChipPortal>
            <NativeChatWorkerDockFrame overlay>
              <Tray open={false} rows={running} />
            </NativeChatWorkerDockFrame>
          </WorkerChipPortal>
        }
      >
        <NativeChatMessageList
          session={session}
          isWorking={false}
          expandSignal={false}
          workerChip={<NativeChatWorkerChipSlot />}
        />
      </NativeChatWorkerChipHost>
    </div>
  )
}

/** The real list at its end under the real "3 running" pill, with the last turn's subagent summary to open. */
export const listRosterAtEnd = defineFixture({ width: 640, render: () => <RealList /> })

const manyTurns: NativeChatMessage[] = Array.from({ length: 22 }, (_, index) => [
  row(`many-ask-${index}`, 'user', [text(`Check step ${index + 1} of the parser change.`)]),
  row(`many-reply-${index}`, 'assistant', [
    text(
      index % 3 === 0
        ? `Step ${index + 1} is done. The parser keeps its tokens in order, the empty-input case has a test, and the narrow layout still truncates titles before statuses.`
        : `Step ${index + 1} is done; the parser keeps its tokens in order.`
    )
  ])
]).flat()

/** The real list with no messages, in a short window. */
export const listEmpty = defineFixture({
  width: 640,
  render: () => <RealList rows={[]} height={320} />
})

/** One prompt and its reply, in a short window. */
export const listOne = defineFixture({
  width: 640,
  render: () => <RealList rows={manyTurns.slice(0, 2)} height={320} />
})

/** 22 turns (44 messages) at the end, in a short window. */
export const listMany = defineFixture({
  width: 640,
  render: () => <RealList rows={manyTurns} height={320} />
})

/** The same at a narrow width. */
export const listManyNarrow = defineFixture({
  width: 340,
  render: () => <RealList rows={manyTurns} height={480} />
})

const staticContext: NativeChatTranscriptRowContext = {
  expandSignal: false,
  revealedDiff: null,
  taskListPredecessors: new Map(),
  expandedTurnIds: new Set(),
  onToggleExpandedTurn: () => {},
  onScrollMessageToTop: () => {},
  onRevealDiff: () => {}
}

// A prompt with the "New" line opening the reply under it, as a reader coming back sees it.
const newLineMessages: NativeChatMessage[] = [
  row('new-ask', 'user', [text('Summarize the parser change in one line.')]),
  row('new-reply', 'assistant', [text('The parser now has a test for empty input.')])
]

function PromptWithNewLine() {
  const slots = buildNativeChatTranscriptSlots({
    messages: newLineMessages,
    turnKeys: newLineMessages.map(() => 'new-ask'),
    liveTurnKey: undefined,
    receipts: new Map(),
    turnStatuses: { active: null, completedByTurn: {} },
    turnDiffs: new Map(),
    expandedTurnKeys: new Set(),
    isWorking: false,
    lifecycleWorking: false
  })
  const marker = {
    key: 'new-reply',
    place: 'above-row' as const,
    onDismiss: () => {}
  }
  return (
    <div className="native-chat-appearance flex flex-col gap-4 bg-chat-pane p-4">
      {slots.map((slot, index) => {
        const next = slots[index + 1]
        const id = slot.kind === 'message' ? slot.message.id : slot.agentId
        return (
          <NativeChatTranscriptRow
            key={id}
            slot={slot}
            context={staticContext}
            newRowsMarker={id === marker.key ? marker : undefined}
            newRowsMarkerBelow={next?.kind === 'message' && next.message.id === marker.key}
          />
        )
      })}
    </div>
  )
}

/** A prompt, then the "New" line above the reply under it. */
export const promptNewLine = defineFixture({ width: 560, render: () => <PromptWithNewLine /> })

const provenanceSessionId = createOrcaSessionId(() => '00000000-0000-4000-8000-000000000270')

function provenanceSender(name: string): NonNullable<NativeChatMessage['from']> {
  return {
    kind: 'agent',
    senders: [
      {
        party: {
          address: `orca_session_id:${provenanceSessionId}`,
          terminalHandle: null,
          orcaSessionId: provenanceSessionId
        },
        name
      }
    ],
    orchestration: {
      message: 'mail-notice',
      mailbox: 'fixture-mailbox',
      dispatchId: null,
      messages: []
    }
  }
}

const provenanceMessages: NativeChatMessage[] = [
  row('boundary-manual', 'user', [text('Review the parser change.')]),
  row('boundary-manual-answer', 'assistant', [text('The parser review is complete.')]),
  {
    ...row('boundary-scheduled', 'user', [text('Run the nightly review.')]),
    automationRun: {
      runId: 'fixture-run',
      automation: {
        id: 'fixture-automation',
        name: 'Nightly review',
        enabled: true,
        nextRunAt: 86400000,
        updatedAt: 0,
        dtstart: 0,
        rrule: 'FREQ=DAILY',
        workspaceId: null
      },
      trigger: 'scheduled',
      instructionsLength: 0
    }
  },
  row('boundary-scheduled-answer', 'assistant', [
    text('The scheduled review found no regressions.')
  ]),
  {
    ...row('boundary-mail-alpha', 'user', [text('Alpha sent a review result.')]),
    from: provenanceSender('Alpha bot')
  },
  row('boundary-mail-alpha-answer', 'assistant', [text('Alpha’s result is recorded.')]),
  {
    ...row('boundary-mail-beta', 'user', [text('Beta sent a follow-up in the same session.')]),
    from: provenanceSender('Beta bot')
  },
  row('boundary-provider-answer', 'assistant', [text('This turn resumed without a user bubble.')]),
  row('boundary-reply-wake', 'system', [
    {
      type: 'text',
      text: 'orca · reply-boundary',
      providerFrame: {
        ...AGENT_SESSION_REPLY_BOUNDARY_FRAME,
        payload: { head: '', byteLength: 0, digest: '', truncated: false }
      }
    }
  ]),
  row('boundary-provider-resumed', 'assistant', [text('A system wake resumed the same turn.')])
]

function TurnProvenance() {
  const slots = buildNativeChatTranscriptSlots({
    messages: provenanceMessages,
    turnKeys: [
      'boundary-manual',
      'boundary-manual',
      'boundary-scheduled',
      'boundary-scheduled',
      'boundary-mail-alpha',
      'boundary-mail-alpha',
      'boundary-mail-beta',
      'provider-turn',
      'provider-turn',
      'provider-turn'
    ],
    liveTurnKey: undefined,
    receipts: new Map(),
    turnStatuses: {
      active: null,
      completedByTurn: {
        'provider-turn': {
          startedAt: Date.parse('2026-12-04T15:52:00Z'),
          thinking: false,
          workedSeconds: 45
        }
      }
    },
    turnDiffs: new Map(),
    expandedTurnKeys: new Set(),
    isWorking: false,
    lifecycleWorking: false
  })
  return (
    <div className="native-chat-appearance bg-chat-pane p-4">
      <NativeChatTranscriptRowStack slots={slots} context={staticContext} />
    </div>
  )
}

/** Manual, automation, cross-bot, provider-opened and in-turn wake boundaries. */
export const turnProvenance = defineFixture({ width: 760, render: () => <TurnProvenance /> })

// A group chat's column as BotGroupChat draws it: clipped sideways, in a scroller with no gutter.
function GroupChatColumn({ fontSize }: { fontSize?: number }) {
  const theme = document.documentElement.classList.contains('dark') ? 'dark' : 'light'
  const slots = buildNativeChatTranscriptSlots({
    messages: newLineMessages,
    turnKeys: newLineMessages.map(() => 'new-ask'),
    liveTurnKey: undefined,
    receipts: new Map(),
    turnStatuses: { active: null, completedByTurn: {} },
    turnDiffs: new Map(),
    expandedTurnKeys: new Set(),
    isWorking: false,
    lifecycleWorking: false
  })
  return (
    <div
      className={`${NATIVE_CHAT_APPEARANCE_ROOT_CLASS} h-[260px]`}
      style={nativeChatAppearanceStyle({
        theme,
        ...(fontSize ? { nativeChatAppearance: { fontSize } } : {})
      })}
    >
      <div
        data-fixture-group-scroller=""
        className="scrollbar-sleek h-full overflow-x-hidden overflow-y-auto [scrollbar-gutter:stable_both-edges]"
      >
        <NativeChatTranscriptColumn className={BOT_GROUP_TRANSCRIPT_COLUMN_CLASS}>
          <NativeChatTranscriptRowStack slots={slots} context={staticContext} />
        </NativeChatTranscriptColumn>
      </div>
    </div>
  )
}

/** A group chat's reply and its actions in a narrow pane, at the default chat text size. */
export const groupChatActions = defineFixture({ width: 360, render: () => <GroupChatColumn /> })

/** The same at the largest chat text size. */
export const groupChatActionsLarge = defineFixture({
  width: 360,
  render: () => <GroupChatColumn fontSize={MAX_NATIVE_CHAT_FONT_SIZE} />
})
