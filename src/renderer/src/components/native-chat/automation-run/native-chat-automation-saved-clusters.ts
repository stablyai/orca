// Automations an agent saved one after another join one slot, so they draw as one receipt: a caption
// ("Created 4 automations"), then one quiet row each. The slot reuses the cluster member list
// (`itemNotes`), so find, the "New" line and timed rows reach each member, and a bot chat's update
// fold leaves the receipt alone. A wait or a webhook automation draws its own row or card, so it ends
// the receipt.
import type { NativeChatMessage } from '../../../../../shared/native-chat/native-chat-types'
import { automationHookId } from '../../../../../shared/automation-event-triggers'
import type { NativeChatRowTypography } from '../viewport/virtualization/native-chat-row-height-estimate'
import type {
  NativeChatMessageSlot,
  NativeChatTranscriptSlot
} from '../conversation/slots/native-chat-transcript-slots'

/** Rows per receipt, so the window still mounts only the rows near the view in a long run. */
export const MAX_NATIVE_CHAT_SAVED_AUTOMATION_CLUSTER = 8

/** The caption's `leading-5`. */
const CAPTION_PX = 20
/** A row's `py-1.5` around its `leading-5` name and `leading-4` trigger line. */
const ROW_PX = 48

function receiptRow(slot: NativeChatTranscriptSlot): slot is NativeChatMessageSlot {
  if (
    slot.kind !== 'message' ||
    !slot.drawsMessage ||
    slot.folded ||
    slot.receipt !== undefined ||
    slot.status !== undefined
  ) {
    return false
  }
  const saved = slot.message.automationSaved
  return saved !== undefined && !saved.automation.once && !automationHookId(saved.automation)
}

function clusterSlot(
  members: readonly NativeChatMessageSlot[],
  typography: NativeChatRowTypography | undefined
): NativeChatMessageSlot {
  const head = members[0]!
  const last = members.at(-1)!
  return {
    ...head,
    itemNotes: members.map((member): NativeChatMessage => member.message),
    trailingRun: members.some((member) => member.trailingRun),
    turnDiff: last.turnDiff,
    openedPullRequests: last.openedPullRequests,
    estimatedHeight: (CAPTION_PX + members.length * ROW_PX) * (typography?.spacingScale ?? 1)
  }
}

export function nativeChatSavedAutomationClusters(
  slots: readonly NativeChatTranscriptSlot[],
  typography?: NativeChatRowTypography,
  /** Messages a timed row (such as an approval) draws after. */
  timedAnchors: ReadonlySet<string | null> = new Set()
): NativeChatTranscriptSlot[] {
  const result: NativeChatTranscriptSlot[] = []
  let members: NativeChatMessageSlot[] = []
  const flush = () => {
    if (members.length > 0) {
      // A lone row takes the same shape, so one saved next to it doesn't remount it.
      result.push(clusterSlot(members, typography))
      members = []
    }
  }
  for (const slot of slots) {
    if (!receiptRow(slot)) {
      flush()
      result.push(slot)
      continue
    }
    if (members.length === MAX_NATIVE_CHAT_SAVED_AUTOMATION_CLUSTER) {
      flush()
    }
    members.push(slot)
    // Anything drawn below a member (its turn's diff or PR card, or a timed row) ends the receipt.
    if (
      slot.turnDiff !== undefined ||
      slot.openedPullRequests !== undefined ||
      timedAnchors.has(slot.message.id)
    ) {
      flush()
    }
  }
  flush()
  return result
}
