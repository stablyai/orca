import { isToolCallBlock, type NativeChatMessage } from '#shared/native-chat/native-chat-types'
import { deriveNativeChatRowContent } from '#shared/native-chat/transcript/row-content/native-chat-row-content'
import type { NativeChatTurnFoldRow } from '#shared/native-chat/transcript/folding/native-chat-turn-fold'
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

/** Build ranges in display order. Invisible rows take no place and don't split a range. */
export function createNativeChatFoldSections(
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
export function markNativeChatFoldSections(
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
