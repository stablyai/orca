import type { NativeChatBlock } from '../../../shared/native-chat/native-chat-types'
import { NATIVE_CHAT_ADVISOR_PRESENTATION } from '../../../shared/native-chat/transcript/notices/native-chat-notice'
import {
  PI_GOAL_CUSTOM_TYPE,
  PI_GOAL_EVENT_FRAME_KIND,
  PI_GOAL_EVENT_FRAME_PROVIDER,
  PI_GOAL_EVENT_PRESENTATION,
  parsePiGoalEventDetails,
  piGoalEventSummaryText
} from '../../../shared/native-chat/transcript/notices/pi-goal-event'
import { extractString } from '../../../shared/text/trimmed-string'
import { asRecord } from '../../ai-vault/parsing/session-record-fields'
import {
  boundPayload,
  PROVIDER_FRAME_PAYLOAD_LIMITS
} from '../agent-session-journal/item-lifecycle/journal-payload-bounds'

/** Decode known OMP/Pi extension customType rows; returns undefined to fall back to raw content. */
export function decodeKnownCustomMessageBlocks(
  record: Record<string, unknown>,
  options?: { compactPiGoal?: boolean }
): NativeChatBlock[] | undefined {
  if (record.customType === PI_GOAL_CUSTOM_TYPE) {
    if (options?.compactPiGoal === false) {
      return undefined
    }
    // pi-goal's content is the LLM-facing continuation prompt; show a compact row from details.
    const event = parsePiGoalEventDetails(record.details)
    if (!event) {
      return undefined
    }
    return [
      {
        type: 'text',
        text: piGoalEventSummaryText(event),
        presentation: PI_GOAL_EVENT_PRESENTATION,
        providerFrame: {
          provider: PI_GOAL_EVENT_FRAME_PROVIDER,
          kind: PI_GOAL_EVENT_FRAME_KIND,
          payload: boundPayload(JSON.stringify(event), PROVIDER_FRAME_PAYLOAD_LIMITS)
        }
      }
    ]
  }
  if (record.customType !== 'advisor') {
    return undefined
  }
  // OMP shows advisor cards from their notes; the content is the model-facing <advisory> markup.
  const notes = asRecord(record.details)?.notes
  const lines = (Array.isArray(notes) ? notes : []).flatMap((value) => {
    const entry = asRecord(value)
    const note = extractString(entry?.note)
    if (!note) {
      return []
    }
    const source = extractString(entry?.advisor) ?? 'Advisor'
    const severity = extractString(entry?.severity)
    return [`${source}${severity ? ` (${severity})` : ''}: ${note}`]
  })
  return lines.length === 0
    ? []
    : [{ type: 'text', text: lines.join('\n'), presentation: NATIVE_CHAT_ADVISOR_PRESENTATION }]
}
