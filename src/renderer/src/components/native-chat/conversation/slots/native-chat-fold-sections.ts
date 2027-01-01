import { isToolCallBlock, type NativeChatMessage } from '#shared/native-chat/native-chat-types'
import { isNativeChatOrcaCard } from '#shared/native-chat/native-chat-orca-card'
import {
  deriveNativeChatRowContent,
  nativeChatRowRendersContent
} from '#shared/native-chat/transcript/row-content/native-chat-row-content'
import {
  nativeChatTurnFold,
  nativeChatTurnFoldRow,
  type NativeChatTurnFoldRow
} from '#shared/native-chat/transcript/folding/native-chat-turn-fold'
import { nativeChatStoppedTurnKeys } from '#shared/native-chat/transcript/turns/native-chat-turn-status'
import { drawsNonSuppressedUsageLimitRow } from './native-chat-usage-limit-notice-row'
import type { NativeChatTranscriptSlotsInput } from './native-chat-transcript-input'
import type {
  NativeChatExpandedTurns,
  NativeChatFoldTarget
} from '../../messages/disclosure/native-chat-expanded-keys'
import type { NativeChatTranscriptSlot } from './native-chat-transcript-slots'
import {
  NATIVE_CHAT_ONE_LINE_ROW_PX,
  NATIVE_CHAT_ROW_GAP_PX
} from '../../viewport/virtualization/native-chat-row-height-estimate'

export type NativeChatFoldSection = NativeChatFoldTarget & {
  expanded: boolean
  messages: number
  toolSteps: number
  toolResults: number
  otherSteps: number
  afterSteer: boolean
}

const NO_OPEN_TURNS: ReadonlySet<string> = new Set()

export function createNativeChatSlotFold(
  input: NativeChatTranscriptSlotsInput,
  messages: readonly NativeChatMessage[],
  settledTurnKeys: ReadonlySet<string>,
  markerAnswers: ReadonlyMap<number, number>,
  undrawn: ReadonlySet<number>
) {
  const { expandedTurnKeys, expandedSections, receipts, turnKeys, unfoldBotUpdates } = input
  const liveThoughts = new Set(input.liveThoughtIds)
  const rows = messages.map((message, index) =>
    nativeChatTurnFoldRow(
      message,
      turnKeys[index],
      receipts.get(message.id),
      input.botAnswers,
      input.showsMcpApp
    )
  )
  const sections =
    expandedSections && !unfoldBotUpdates
      ? createNativeChatFoldSections(expandedSections, input.cutTurnKey)
      : undefined
  const { foldedRows, foldableTurnKeys, keptFailures } = nativeChatTurnFold({
    rows,
    markerAnswers,
    settledTurnKeys,
    stoppedTurnKeys: new Set(nativeChatStoppedTurnKeys(input.turnStatuses.completedByTurn)),
    // Keep the same range boundaries when a whole turn is open.
    expandedTurnKeys: sections ? NO_OPEN_TURNS : expandedTurnKeys
  })
  const hidden = sections?.hidden ?? foldedRows
  function row(
    index: number,
    message: NativeChatMessage,
    previous: NativeChatTranscriptSlot | undefined
  ) {
    const facts = rows[index]!
    const receipt = receipts.get(message.id)
    const canDraw =
      !undrawn.has(index) &&
      message.mergedInto === undefined &&
      (isNativeChatOrcaCard(message) || nativeChatRowRendersContent(message.blocks)) &&
      drawsNonSuppressedUsageLimitRow(message, input.usageLimitNoticeDraws) &&
      !liveThoughts.has(message.id)
    const foldable = !unfoldBotUpdates && foldedRows.has(index)
    const turnOpen = facts.turnKey !== undefined && expandedTurnKeys.has(facts.turnKey)
    const section = sections?.sectionFor(
      index,
      message,
      facts,
      foldable && canDraw && !receipt,
      turnOpen,
      previous
    )
    const folded = undrawn.has(index) || (foldable && !turnOpen && !section?.expanded)
    return {
      receipt,
      folded,
      drawsRow: receipt !== undefined || (canDraw && !folded),
      section: section && (section.expanded || section.id === message.id) ? section : undefined,
      keptFailure: keptFailures.has(index) && !turnOpen
    }
  }
  return {
    row,
    foldableTurnKeys,
    markSections(slots: readonly NativeChatTranscriptSlot[]) {
      if (sections) {
        markNativeChatFoldSections(slots, sections.heads, input.typography?.spacingScale ?? 1)
      }
    },
    foldedTurnOf(messageId: string) {
      const index = messages.findIndex(({ id }) => id === messageId)
      return !unfoldBotUpdates && hidden.has(index) ? turnKeys[index] : undefined
    }
  }
}

/** Build ranges in display order. Invisible rows take no place and don't split a range. */
function createNativeChatFoldSections(
  expanded: NativeChatExpandedTurns,
  cutTurnKey: string | undefined
) {
  const heads = new Map<string, string[]>()
  const steered = new Set<string>()
  const hidden = new Set<number>()

  function sectionFor(
    index: number,
    message: NativeChatMessage,
    facts: NativeChatTurnFoldRow,
    foldable: boolean,
    turnOpen: boolean,
    previous: NativeChatTranscriptSlot | undefined
  ): NativeChatFoldSection | undefined {
    const { turnKey } = facts
    if (turnKey === undefined) {
      return
    }
    if (facts.steersTurn) {
      steered.add(turnKey)
    }
    if (!foldable) {
      return
    }
    const open = expanded.get(turnKey)
    // Don't decorate the live snapshot held open while a turn settles.
    if (turnOpen && open !== 'all') {
      return
    }
    if (turnKey === cutTurnKey) {
      hidden.add(index)
      return
    }
    let section =
      previous?.kind === 'message' && previous.turnKey === turnKey ? previous.section : undefined
    if (!section) {
      const turnHeads = heads.get(turnKey) ?? []
      turnHeads.push(message.id)
      heads.set(turnKey, turnHeads)
      section = {
        id: message.id,
        turnHeads,
        expanded: open === 'all' || open?.has(message.id) === true,
        messages: 0,
        toolSteps: 0,
        toolResults: 0,
        otherSteps: 0,
        afterSteer: false
      }
    }
    const { tools } = deriveNativeChatRowContent(message.blocks)
    for (const block of tools) {
      if (isToolCallBlock(block)) {
        section.toolSteps++
      } else {
        section.toolResults++
      }
    }
    if ((facts.role === 'assistant' && facts.rendersProse) || facts.narrates) {
      section.messages++
      section.afterSteer ||= Boolean(facts.replyEnd || facts.narrates) && steered.has(turnKey)
    } else if (tools.length === 0) {
      section.otherSteps++
    }
    if (!section.expanded) {
      hidden.add(index)
    }
    return section
  }

  return { sectionFor, heads, hidden }
}

/** Runs and image strips can combine rows, so place the two controls on the final slots. */
function markNativeChatFoldSections(
  slots: readonly NativeChatTranscriptSlot[],
  heads: ReadonlyMap<string, readonly string[]>,
  scale: number
): void {
  for (const [index, slot] of slots.entries()) {
    if (slot.kind !== 'message') {
      continue
    }
    if (slot.status && slot.turnKey !== undefined) {
      slot.turnFolds = heads.has(slot.turnKey)
      slot.hasSections = slot.turnFolds
    }
    const { section } = slot
    if (!section) {
      continue
    }
    const previous = slots[index - 1]
    const next = slots[index + 1]
    slot.startsSection = previous?.kind !== 'message' || previous.section !== section
    slot.endsSection = next?.kind !== 'message' || next.section !== section
    const buttons = Number(slot.startsSection) + Number(slot.endsSection && section.expanded)
    const hasContent = slot.drawsMessage || slot.status || slot.turnDiff || slot.openedPullRequests
    if (!hasContent) {
      slot.estimatedHeight = NATIVE_CHAT_ONE_LINE_ROW_PX * scale
    } else {
      const gap = section.expanded ? NATIVE_CHAT_ROW_GAP_PX / 2 : NATIVE_CHAT_ROW_GAP_PX
      slot.estimatedHeight += buttons * (NATIVE_CHAT_ONE_LINE_ROW_PX + gap) * scale
    }
  }
}
