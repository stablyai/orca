import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { ConfirmationDialogProvider } from '../../../dismiss/confirmation/confirmation-dialog'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import type { AgentTurnOutcome } from '../../../../../../shared/agent-status/lifecycle/agent-turn-outcome'
import { buildNativeChatTranscriptSlots } from '../../conversation/slots/native-chat-transcript-slots'
import {
  NativeChatTranscriptRow,
  type NativeChatTranscriptRowContext
} from '../rows/NativeChatTranscriptRow'
import { NativeChatRewindContext } from './native-chat-rewind-context'
import type { NativeChatRewindSurface } from './use-native-chat-rewind-host'

const start = Date.parse('2026-12-20T09:30:00Z')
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
  blocks: [{ type: 'text', text: value }]
})

const messages = [
  row('first', 'user', 'Rename the greeting helper to formatGreeting.', 0),
  row('first-reply', 'assistant', 'Renamed it and updated the two call sites.', 1),
  row('second', 'user', 'Now rewrite the whole settings page in Svelte.', 2),
  row('second-reply', 'assistant', 'Starting with the settings layout component…', 2)
]
const turnKeys = ['first', 'first', 'second', 'second']

const context: NativeChatTranscriptRowContext = {
  expandSignal: false,
  revealedDiff: null,
  taskListPredecessors: new Map(),
  expandedTurnIds: new Set(),
  latestTurnKey: 'second',
  onToggleExpandedTurn: () => {},
  onScrollMessageToTop: () => {},
  onRevealDiff: () => {}
}

const rewindSurface = (disabledReason: string | null): NativeChatRewindSurface => ({
  disabledReason,
  eligibleItemIds: new Set(['first', 'second']),
  request: async () => {},
  revert: async () => {}
})
const idleRewind = rewindSurface(null)
const busyRewind = rewindSurface('Available when chat is idle')

function StoppedTurnScene({
  lastVerdict,
  rewind = idleRewind
}: {
  lastVerdict: AgentTurnOutcome
  rewind?: NativeChatRewindSurface
}) {
  const slots = buildNativeChatTranscriptSlots({
    messages,
    turnKeys,
    liveTurnKey: undefined,
    receipts: new Map(),
    turnStatuses: {
      active: null,
      completedByTurn: {
        first: { startedAt: start, thinking: false, workedSeconds: 48, verdict: 'success' },
        second: {
          startedAt: start + 120_000,
          thinking: false,
          workedSeconds: 6,
          verdict: lastVerdict
        }
      }
    },
    turnDiffs: new Map(),
    expandedTurnKeys: new Set(),
    isWorking: false,
    lifecycleWorking: false
  })
  return (
    <ConfirmationDialogProvider>
      <NativeChatRewindContext.Provider value={rewind}>
        <div className="native-chat-appearance flex flex-col gap-4 bg-chat-pane p-4">
          {slots.map((slot) => (
            <NativeChatTranscriptRow
              key={slot.kind === 'message' ? slot.message.id : slot.agentId}
              slot={slot}
              context={context}
            />
          ))}
        </div>
      </NativeChatRewindContext.Provider>
    </ConfirmationDialogProvider>
  )
}

/** The newest turn was stopped: Revert sits at the end of its "Interrupted after" line. */
export const stopped = defineFixture({
  width: 560,
  render: () => <StoppedTurnScene lastVerdict="cancellation" />
})
export const stoppedNarrow = defineFixture({
  width: 300,
  render: () => <StoppedTurnScene lastVerdict="cancellation" />
})
/** The chat is busy, so Revert stays but explains why it can't run yet. */
export const stoppedBusy = defineFixture({
  width: 560,
  render: () => <StoppedTurnScene lastVerdict="cancellation" rewind={busyRewind} />
})
/** A steer ('superseded') also reads "Interrupted", but its next turn answers: no Revert. */
export const steered = defineFixture({
  width: 560,
  render: () => <StoppedTurnScene lastVerdict="superseded" />
})
