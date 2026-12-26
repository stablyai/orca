import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import { nativeChatBotMessageCardOf } from '../../../../../../src/shared/native-chat/bot-cards/native-chat-bot-card-kind'
import type { NativeChatLiveLine } from '../../../../../../src/shared/native-chat/transcript/row-content/native-chat-live-line'
import { splitNativeChatBlocks } from '../../../../../../src/shared/native-chat/tools/native-chat-tool-fold'
import { nativeChatToolRunHeader } from '../../../../../../src/shared/native-chat/tools/native-chat-tool-run-header'
import {
  describeNativeChatActiveTurnLabel,
  type NativeChatTurnStatus
} from '../../../../../../src/shared/native-chat/transcript/turns/native-chat-turn-status'

/** Where the live line sits against the live turn's line:
 *  - `apart`: rows lie between them, or no turn line is drawn;
 *  - `under`: right under the turn line, so its hairline divides them;
 *  - `merged`: right under it with only the bare "Working…" or "Waiting for <agent>…", which repeats it;
 *    the turn line spins instead until a step, thinking or reasoning shows;
 *  - `repeats`: under the live turn's tool run, drawn last, with the step its header already names
 *    ("Running a command" under "Running 2 commands"), so it is not drawn. */
export type MobileNativeChatLiveLinePlacement = 'apart' | 'under' | 'merged' | 'repeats'

type TurnLineFacts = {
  active: NativeChatTurnStatus | null
  activeTurnKey: string | null | undefined
  bars: ReadonlyMap<string, { index: number; above: boolean }>
  quiet: { turns: ReadonlySet<string> } | null
  rows: readonly NativeChatMessage[]
  /** The rows the list draws; the live line comes right after the last. */
  listMessages: readonly NativeChatMessage[]
  /** A listed reply of which nothing draws. */
  undrawn: (row: NativeChatMessage, at: number) => boolean
  /** The newest row that speaks or acts: its tool run is the live one while its turn works. */
  liveRun: { trailingRunIndex: number; inLiveWorkingTurn: (index: number) => boolean }
}

function repeatsLiveRun(
  line: NativeChatLiveLine,
  { rows, listMessages, undrawn, liveRun: { trailingRunIndex, inLiveWorkingTurn } }: TurnLineFacts
): boolean {
  const run = rows[trailingRunIndex]
  if (
    line.reasoning ||
    !run ||
    listMessages.findLast((row, at) => !undrawn(row, at))?.id !== run.id ||
    !inLiveWorkingTurn(trailingRunIndex)
  ) {
    return false
  }
  // The run's spinner already says the turn is working: a bare "Working…" or the step it names would
  // only add a second spinner under it.
  const label = describeNativeChatActiveTurnLabel({ ...line, waitingFor: null })
  if (label.source !== 'activity' && !(label.source === 'status' && label.key === 'working')) {
    return false
  }
  const header = nativeChatToolRunHeader(splitNativeChatBlocks(run.blocks).tools, {
    activeTurnIsWorking: true
  })
  return header.work.length > 0 && !header.askIsActive
}

export function mobileNativeChatLiveLinePlacement(
  line: NativeChatLiveLine | null,
  facts: TurnLineFacts
): MobileNativeChatLiveLinePlacement {
  const { active, activeTurnKey, bars, quiet, rows, listMessages, undrawn } = facts
  if (line && repeatsLiveRun(line, facts)) {
    return 'repeats'
  }
  if (!line || !active || activeTurnKey == null || quiet?.turns.has(activeTurnKey)) {
    return 'apart'
  }
  const bar = bars.get(activeTurnKey)
  const barRow = bar && !bar.above ? rows[bar.index] : undefined
  // The live line discloses its reasoning, whose own row then draws nothing between them.
  const liveReasoningId = line.reasoning?.message.id
  const lastDrawn = listMessages.findLast(
    (row, at) => row.id !== liveReasoningId && !undrawn(row, at)
  )
  // Only a person's plain message draws the turn line under itself; notices, automations and cards draw their own row.
  if (
    !barRow ||
    barRow.id !== lastDrawn?.id ||
    barRow.role !== 'user' ||
    barRow.orcaNotice ||
    barRow.automationRun ||
    barRow.automationRunNotStarted ||
    barRow.automationSaved ||
    barRow.waitEnded ||
    nativeChatBotMessageCardOf(barRow)
  ) {
    return 'apart'
  }
  // Read without the agent's name: "Waiting for <agent>…" is the same fallback, named.
  const label = describeNativeChatActiveTurnLabel({ ...line, waitingFor: null })
  return label.source === 'status' && label.key === 'working' && !line.reasoning
    ? 'merged'
    : 'under'
}
