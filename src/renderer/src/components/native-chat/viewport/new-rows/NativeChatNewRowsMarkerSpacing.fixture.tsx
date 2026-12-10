import { defineFixture } from '../../../../component-fixtures/component-fixture'
import type {
  NativeChatBlock,
  NativeChatMessage
} from '../../../../../../shared/native-chat/native-chat-types'
import { buildNativeChatTranscriptSlots } from '../../conversation/slots/native-chat-transcript-slots'
import {
  NativeChatTranscriptRow,
  type NativeChatTranscriptRowContext
} from '../../messages/rows/NativeChatTranscriptRow'
import type { NativeChatNewRowsMarkerState } from './native-chat-new-rows-marker'

const start = Date.parse('2026-12-04T15:14:00Z')
const row = (
  id: string,
  role: NativeChatMessage['role'],
  value: string,
  minutes: number
): NativeChatMessage => ({
  id,
  role,
  timestamp: start + minutes * 60_000,
  source: 'transcript',
  blocks: [{ type: 'text', text: value } satisfies NativeChatBlock]
})

const context: NativeChatTranscriptRowContext = {
  expandSignal: false,
  revealedDiff: null,
  taskListPredecessors: new Map(),
  expandedTurnIds: new Set(),
  onToggleExpandedTurn: () => {},
  onScrollMessageToTop: () => {},
  readerAtEnd: () => false,
  onRevealDiff: () => {}
}

type Scene = {
  messages: NativeChatMessage[]
  /** Each message's turn; all one turn when absent. */
  turnKeys?: string[]
  /** Marks the first message's turn as finished, so its "Worked for" bar draws under the prompt. */
  worked?: boolean
  marker: Pick<NativeChatNewRowsMarkerState, 'key' | 'place'>
}

const scenes = {
  // The "New" line opens the reply row under your prompt.
  prompt: {
    messages: [
      row('ask', 'user', 'Summarize the parser change in one line.', 0),
      row('reply', 'assistant', 'The parser now has a test for empty input.', 1)
    ],
    marker: { key: 'reply', place: 'above-row' }
  },
  // The "New" line sits between your prompt and its turn's "Worked for" bar.
  turnBar: {
    messages: [
      row('ask', 'user', 'Rename the token reader and run the tests.', 0),
      row('reply', 'assistant', 'Renamed it to readToken and all parser tests pass.', 4)
    ],
    worked: true,
    marker: { key: 'ask', place: 'above-turn-bar' }
  },
  // The same under a prompt the owner handed over with the workspace, drawn under its divider.
  tookOver: {
    messages: [
      {
        ...row('ask', 'user', 'Finish the parser fix and open the PR.', 0),
        orcaNotice: 'took-over',
        tookOver: { workspace: 'parser-fix', goal: 'Finish the parser fix and open the PR.' }
      },
      row('reply', 'assistant', 'The parser fix is in and the PR is open.', 4)
    ],
    worked: true,
    marker: { key: 'ask', place: 'above-turn-bar' }
  },
  // The "New" line opens a woken turn's reply, under the earlier turn's reply and its actions.
  reply: {
    messages: [
      row('ask', 'user', 'Check the narrow layout too.', 0),
      row('reply-1', 'assistant', 'Titles truncate before statuses at narrow widths.', 1),
      row('reply-2', 'assistant', 'The gate passed on the final change.', 6)
    ],
    turnKeys: ['ask', 'ask', 'woken'],
    marker: { key: 'reply-2', place: 'above-row' }
  }
} satisfies Record<string, Scene>

/** Shows the hover-only actions as a pointer resting on the row would. */
const SHOW_HOVER_ACTIONS =
  '[data-fixture-hovered] [data-native-chat-find-skip] { opacity: 1 !important; z-index: 10; }'

function NewLineScene({ scene, hovered }: { scene: Scene; hovered: boolean }) {
  const slots = buildNativeChatTranscriptSlots({
    messages: scene.messages,
    turnKeys: scene.turnKeys ?? scene.messages.map(() => 'ask'),
    liveTurnKey: undefined,
    receipts: new Map(),
    turnStatuses: {
      active: null,
      completedByTurn: scene.worked
        ? { ask: { startedAt: start, thinking: false, workedSeconds: 251 } }
        : {}
    },
    turnDiffs: new Map(),
    expandedTurnKeys: new Set(),
    isWorking: false,
    lifecycleWorking: false
  })
  const marker: NativeChatNewRowsMarkerState = {
    ...scene.marker,
    arriving: false,
    onArrived: () => {},
    onDismiss: () => {},
    actedSinceArrival: () => false
  }
  return (
    <div
      data-fixture-hovered={hovered ? '' : undefined}
      className="native-chat-appearance flex flex-col gap-4 bg-chat-pane p-4"
    >
      {hovered ? <style>{SHOW_HOVER_ACTIONS}</style> : null}
      {slots.map((slot, index) => {
        const next = slots[index + 1]
        const id = slot.kind === 'message' ? slot.message.id : slot.agentId
        return (
          <NativeChatTranscriptRow
            key={id}
            slot={slot}
            context={context}
            newRowsMarker={id === marker.key ? marker : undefined}
            newRowsMarkerBelow={
              marker.place === 'above-row' &&
              next?.kind === 'message' &&
              next.message.id === marker.key
            }
          />
        )
      })}
    </div>
  )
}

const scene = (name: keyof typeof scenes, width: number, hovered: boolean) =>
  defineFixture({ width, render: () => <NewLineScene scene={scenes[name]} hovered={hovered} /> })

/** Your prompt, then the "New" line opening the reply row. */
export const promptRest = scene('prompt', 560, false)
export const promptHovered = scene('prompt', 560, true)
export const promptHoveredNarrow = scene('prompt', 320, true)
/** Your prompt, then the "New" line above its turn's "Worked for" bar. */
export const turnBarRest = scene('turnBar', 560, false)
export const turnBarHovered = scene('turnBar', 560, true)
export const turnBarHoveredNarrow = scene('turnBar', 320, true)
/** A handed-over prompt under its divider, then the "New" line above its turn's bar. */
export const tookOverRest = scene('tookOver', 560, false)
export const tookOverHovered = scene('tookOver', 560, true)
/** An earlier reply, then the "New" line opening a later one. */
export const replyRest = scene('reply', 560, false)
export const replyHovered = scene('reply', 560, true)
export const replyHoveredNarrow = scene('reply', 320, true)
