import { nativeChatRowRendersProse } from '../../../../../../shared/native-chat/transcript/folding/native-chat-trailing-run'
import type { NativeChatTranscriptSlot } from '../../conversation/slots/native-chat-transcript-slots'

export const ASSISTANT_RESPONSE_SNAP_TOLERANCE_PX = 24

export type AssistantResponseJumpDirection = 'previous' | 'next'

export type AssistantResponseTarget = {
  slotIndex: number
  messageId: string
}

export type AssistantResponseVirtualItem = {
  index: number
  start: number
}

type AssistantTurnGroup = {
  fallback: AssistantResponseTarget
  prose: AssistantResponseTarget | null
}

/** One jump target per assistant turn: prefers the first prose/image row over leading work runs. */
export function collectAssistantResponseTargets(
  slots: readonly NativeChatTranscriptSlot[]
): AssistantResponseTarget[] {
  const groups: AssistantTurnGroup[] = []
  const groupsByTurnKey = new Map<string, AssistantTurnGroup>()
  let currentUnturnedGroup: AssistantTurnGroup | null = null

  for (let slotIndex = 0; slotIndex < slots.length; slotIndex += 1) {
    const slot = slots[slotIndex]!
    if (slot.kind !== 'message' || slot.message.role !== 'assistant') {
      currentUnturnedGroup = null
      continue
    }
    if (slot.turnKey !== undefined) {
      currentUnturnedGroup = null
    }
    if (!slot.drawsMessage || slot.receipt) {
      continue
    }
    const candidate: AssistantResponseTarget = { slotIndex, messageId: slot.message.id }
    const isProse = !slot.workRun && nativeChatRowRendersProse(slot.message)
    if (slot.turnKey !== undefined) {
      const existing = groupsByTurnKey.get(slot.turnKey)
      if (!existing) {
        const created: AssistantTurnGroup = {
          fallback: candidate,
          prose: isProse ? candidate : null
        }
        groupsByTurnKey.set(slot.turnKey, created)
        groups.push(created)
      } else if (existing.prose === null && isProse) {
        existing.prose = candidate
      }
    } else if (!currentUnturnedGroup) {
      currentUnturnedGroup = { fallback: candidate, prose: isProse ? candidate : null }
      groups.push(currentUnturnedGroup)
    } else if (currentUnturnedGroup.prose === null && isProse) {
      currentUnturnedGroup.prose = candidate
    }
  }

  return groups
    .map((group) => group.prose ?? group.fallback)
    .sort((a, b) => a.slotIndex - b.slotIndex)
}

function targetTopDelta(
  slotIndex: number,
  scrollTop: number,
  virtualItems: readonly AssistantResponseVirtualItem[],
  virtualStartByIndex: ReadonlyMap<number, number>,
  rowTopOffset: (slotIndex: number) => number | null
): number | null {
  const measured = rowTopOffset(slotIndex)
  if (measured !== null) {
    return measured
  }
  const virtualStart = virtualStartByIndex.get(slotIndex)
  if (virtualStart !== undefined) {
    return virtualStart - scrollTop
  }
  const firstItem = virtualItems[0]
  const lastItem = virtualItems.at(-1)
  if (!firstItem || !lastItem) {
    return null
  }
  if (slotIndex < firstItem.index) {
    return Number.NEGATIVE_INFINITY
  }
  if (slotIndex > lastItem.index) {
    return Number.POSITIVE_INFINITY
  }
  const nextItem = virtualItems.find((item) => item.index > slotIndex)
  return nextItem && nextItem.start - scrollTop <= 0
    ? Number.NEGATIVE_INFINITY
    : Number.POSITIVE_INFINITY
}

export type ResolveAssistantResponseJumpTargetInput = {
  targets: readonly AssistantResponseTarget[]
  direction: AssistantResponseJumpDirection
  scrollTop: number
  clientHeight: number
  scrollHeight: number
  virtualItems: readonly AssistantResponseVirtualItem[]
  rowTopOffset: (slotIndex: number) => number | null
  activeJumpMessageId?: string | null
  snapTolerancePx?: number
}

export function resolveAssistantResponseJumpTarget({
  targets,
  direction,
  scrollTop,
  clientHeight,
  scrollHeight,
  virtualItems,
  rowTopOffset,
  activeJumpMessageId = null,
  snapTolerancePx = ASSISTANT_RESPONSE_SNAP_TOLERANCE_PX
}: ResolveAssistantResponseJumpTargetInput): AssistantResponseTarget | null {
  if (targets.length === 0) {
    return null
  }
  if (activeJumpMessageId) {
    const activeIndex = targets.findIndex((target) => target.messageId === activeJumpMessageId)
    if (activeIndex !== -1) {
      return direction === 'previous'
        ? (targets[activeIndex - 1] ?? null)
        : (targets[activeIndex + 1] ?? null)
    }
  }
  if (
    direction === 'next' &&
    (scrollHeight - clientHeight <= 0 || scrollTop >= scrollHeight - clientHeight - 1)
  ) {
    return null
  }
  const virtualStartByIndex = new Map<number, number>(
    virtualItems.map((item) => [item.index, item.start])
  )
  const deltas = targets.map((target) =>
    targetTopDelta(target.slotIndex, scrollTop, virtualItems, virtualStartByIndex, rowTopOffset)
  )
  if (deltas.every((delta) => delta === null)) {
    return direction === 'previous' ? (targets.at(-1) ?? null) : (targets[0] ?? null)
  }
  if (direction === 'previous') {
    for (let index = targets.length - 1; index >= 0; index -= 1) {
      const delta = deltas[index]
      if (delta !== null && delta !== undefined && delta < -snapTolerancePx) {
        return targets[index]!
      }
    }
    return null
  }
  for (let index = 0; index < targets.length; index += 1) {
    const delta = deltas[index]
    if (delta !== null && delta !== undefined && delta > snapTolerancePx) {
      return targets[index]!
    }
  }
  return null
}
