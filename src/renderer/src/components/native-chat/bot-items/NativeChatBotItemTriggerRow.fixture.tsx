import { defineFixture } from '../../../component-fixtures/component-fixture'
import { seededItemMailRow } from '../../../../../shared/bots/bot-item-mail.test-fixture'
import type { NativeChatMessage } from '../../../../../shared/native-chat/native-chat-types'
import type { NativeChatTurnStatus } from '../../../../../shared/native-chat/transcript/turns/native-chat-turn-status'
import { buildNativeChatTranscriptSlots } from '../conversation/slots/native-chat-transcript-slots'
import { nativeChatSlotKey } from '../conversation/slots/native-chat-transcript-slot-selection'
import {
  NativeChatTranscriptRow,
  type NativeChatTranscriptRowContext
} from '../messages/rows/NativeChatTranscriptRow'
import { NATIVE_CHAT_ROW_GAP_PX } from '../viewport/virtualization/native-chat-row-height-estimate'

const NOW = Date.now()
const item = (number: number) => ({ uid: `item-${number}`, number })
const MIGRATION = 'Ship the migration'
const LONG_TITLE =
  'Move every paired server to the new token refresh before the old signing key expires'

const context: NativeChatTranscriptRowContext = {
  expandSignal: false,
  revealedDiff: null,
  taskListPredecessors: new Map(),
  expandedTurnIds: new Set(),
  onToggleExpandedTurn: () => {},
  onScrollMessageToTop: () => {},
  onRevealDiff: () => {}
}

const words = (id: string, role: 'user' | 'assistant', text: string): NativeChatMessage => ({
  id,
  role,
  source: 'transcript',
  timestamp: Date.parse('2026-11-14T15:14:00Z'),
  blocks: [{ type: 'text', text }]
})

type Turn = {
  key: string
  rows: NativeChatMessage[]
  status: 'working' | 'settled' | 'leaving'
}

function Transcript({ turns }: { turns: Turn[] }): React.JSX.Element {
  const live = turns.find(({ status }) => status === 'working')
  const active: NativeChatTurnStatus | null = live
    ? { startedAt: NOW, workedSeconds: null, thinking: false }
    : null
  const slots = buildNativeChatTranscriptSlots({
    messages: turns.flatMap(({ rows }) => rows),
    turnKeys: turns.flatMap(({ key, rows }) => rows.map(() => key)),
    liveTurnKey: live?.key,
    receipts: new Map(),
    turnStatuses: {
      active,
      completedByTurn: Object.fromEntries(
        turns
          .filter(({ status }) => status !== 'working')
          .map(({ key }) => [
            key,
            { startedAt: 0, workedSeconds: 12, thinking: false, verdict: 'success' as const }
          ])
      )
    },
    leavingTurnKeys: new Set(
      turns.filter(({ status }) => status === 'leaving').map(({ key }) => key)
    ),
    turnDiffs: new Map(),
    expandedTurnKeys: new Set(),
    isWorking: live !== undefined,
    lifecycleWorking: live !== undefined,
    botAnswers: true,
    botChat: true
  })
  return (
    <div className="flex flex-col bg-chat-pane p-4" style={{ gap: NATIVE_CHAT_ROW_GAP_PX }}>
      {slots.map((slot) => (
        <NativeChatTranscriptRow key={nativeChatSlotKey(slot)} slot={slot} context={context} />
      ))}
    </div>
  )
}

const asked: Turn = {
  key: 'asked',
  status: 'settled',
  rows: [
    words('asked', 'user', 'Get the migration ready to ship.'),
    words('asked-reply', 'assistant', 'It is ready. I need one answer from you before I run it.')
  ]
}

const answer = seededItemMailRow('answer', [
  {
    items: [item(103)],
    ownerSourced: true,
    wake: { by: 'owner', kind: 'answered', title: MIGRATION }
  }
])
const checkIn = seededItemMailRow('check-in', [
  { items: [item(103)], wake: { by: 'orca', kind: 'checkIn', title: MIGRATION } }
])

export const answerWorking = defineFixture({
  width: 680,
  render: () => <Transcript turns={[asked, { key: 'answer', status: 'working', rows: [answer] }]} />
})

export const checkInWorked = defineFixture({
  width: 680,
  render: () => (
    <Transcript
      turns={[
        asked,
        {
          key: 'check-in',
          status: 'settled',
          rows: [checkIn, words('resumed', 'assistant', 'The vendor replied, so I resumed it.')]
        }
      ]}
    />
  )
})

const quiet = (status: Turn['status']): Turn => ({
  key: 'check-in',
  status,
  rows: status === 'working' ? [checkIn] : [checkIn, words('quiet', 'assistant', 'NO_REPLY')]
})

export const quietRunning = defineFixture({
  width: 680,
  render: () => <Transcript turns={[asked, quiet('working')]} />
})

export const quietLeaving = defineFixture({
  width: 680,
  render: () => <Transcript turns={[asked, quiet('leaving')]} />
})

export const quietGone = defineFixture({
  width: 680,
  render: () => <Transcript turns={[asked, quiet('settled')]} />
})

export const steeredStaysHidden = defineFixture({
  width: 680,
  render: () => <Transcript turns={[{ ...asked, rows: [...asked.rows, answer] }]} />
})

const opened = (row: NativeChatMessage): Turn => ({
  key: row.id,
  status: 'settled',
  rows: [row, words(`${row.id}-reply`, 'assistant', 'Done.')]
})

const VARIANTS: Turn[] = [
  seededItemMailRow('owner-updated', [
    { items: [item(103)], wake: { by: 'owner', title: MIGRATION } }
  ]),
  seededItemMailRow('teammate', [
    {
      items: [item(103)],
      wake: { by: 'teammate', name: 'Ada', kind: 'answered', title: MIGRATION }
    }
  ]),
  seededItemMailRow('teammate-unnamed', [
    { items: [item(103)], wake: { by: 'teammate', title: MIGRATION } }
  ]),
  seededItemMailRow('several', [
    { items: [item(103), item(104)], wake: { by: 'owner', kind: 'answered' } }
  ]),
  seededItemMailRow('many', [
    { items: [103, 104, 105, 106, 107].map(item), wake: { by: 'owner' } }
  ]),
  seededItemMailRow('mixed', [
    { items: [item(103)], wake: { by: 'owner' } },
    { items: [item(104)], wake: { by: 'teammate', name: 'Ada' } }
  ]),
  seededItemMailRow('number-only', [{ items: [item(103)], ownerSourced: true }]),
  seededItemMailRow('nothing-known', [{ pointer: true, ownerSourced: true }])
].map(opened)

export const variants = defineFixture({
  width: 680,
  render: () => <Transcript turns={VARIANTS.slice(0, 4)} />
})

export const fallbacks = defineFixture({
  width: 680,
  render: () => <Transcript turns={VARIANTS.slice(4)} />
})

const LONG: Turn[] = [
  seededItemMailRow('long-owner', [
    { items: [item(1234)], wake: { by: 'owner', kind: 'answered', title: LONG_TITLE } }
  ]),
  seededItemMailRow('long-teammate', [
    {
      items: [item(1234)],
      wake: {
        by: 'teammate',
        name: 'Maximiliana Featherstonehaugh',
        kind: 'answered',
        title: LONG_TITLE
      }
    }
  ])
].map(opened)

export const longNarrow = defineFixture({
  width: 260,
  render: () => <Transcript turns={LONG} />
})

export const focused = defineFixture({
  width: 420,
  render: () => <Transcript turns={LONG} />,
  interact: async (frame) => {
    frame.querySelector<HTMLButtonElement>('button[data-bot-item-trigger-row]')?.focus()
  }
})
