import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import { nativeChatBotMessageCardOf } from '../../../../../../src/shared/native-chat/bot-cards/native-chat-bot-card-kind'
import type { NativeChatLiveLine } from '../../../../../../src/shared/native-chat/transcript/row-content/native-chat-live-line'
import {
  describeNativeChatActiveTurnLabel,
  type NativeChatTurnStatus
} from '../../../../../../src/shared/native-chat/transcript/turns/native-chat-turn-status'

/** Where the live line sits against the live turn's line:
 *  - `apart`: rows lie between them, or no turn line is drawn;
 *  - `under`: right under the turn line, so its hairline divides them;
 *  - `merged`: right under it with only the bare "Working…" or "Waiting for <agent>…", which repeats it;
 *    the turn line spins instead until a step, thinking or reasoning shows. */
export type MobileNativeChatLiveLinePlacement = 'apart' | 'under' | 'merged'

type TurnLineFacts = {
  active: NativeChatTurnStatus | null
  activeTurnKey: string | null | undefined
  bars: ReadonlyMap<string, { index: number; above: boolean }>
  quiet: { turns: ReadonlySet<string> } | null
  rows: readonly NativeChatMessage[]
  /** The rows the list draws; the live line comes right after the last. */
  listMessages: readonly NativeChatMessage[]
}

export function mobileNativeChatLiveLinePlacement(
  line: NativeChatLiveLine | null,
  facts: TurnLineFacts
): MobileNativeChatLiveLinePlacement {
  const { active, activeTurnKey, bars, quiet, rows, listMessages } = facts
  if (!line || !active || activeTurnKey == null || quiet?.turns.has(activeTurnKey)) {
    return 'apart'
  }
  const bar = bars.get(activeTurnKey)
  const barRow = bar && !bar.above ? rows[bar.index] : undefined
  // The live line discloses its reasoning, whose own row then draws nothing between them.
  const liveReasoningId = line.reasoning?.message.id
  const lastDrawn = listMessages.findLast((row) => row.id !== liveReasoningId)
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
