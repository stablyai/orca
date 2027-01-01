// Combine calls/thoughts after slot selection so every intervening visible row ends the run.

import {
  nativeChatSharesPause,
  type NativeChatShownPauses
} from '../../conversation/turns/NativeChatLiveClock'
import { isNativeChatThought } from '#shared/native-chat/transcript/row-content/native-chat-narration'
import { agentJournalItemSubagentId } from '#shared/agent-session/journal/agent-session-journal-producer'
import {
  nativeChatRowTakesKeptFailure,
  nativeChatWorkRunMember,
  nativeChatWorkRunSpans,
  type NativeChatWorkRunRow
} from '#shared/native-chat/transcript/folding/native-chat-work-run'
import {
  type NativeChatRowTypography,
  estimateNativeChatRowHeight,
  nativeChatRowContentMetrics,
  nativeChatWorkRunContentMetrics
} from '../../viewport/virtualization/native-chat-row-height-estimate'
import type {
  NativeChatMessageSlot,
  NativeChatTranscriptSlot
} from '../../conversation/slots/native-chat-transcript-slots'

function takesKeptFailure(
  slot: NativeChatMessageSlot,
  next: NativeChatTranscriptSlot | undefined
): boolean {
  return (
    next?.kind === 'message' &&
    next.keptFailure === true &&
    next.turnKey === slot.turnKey &&
    nativeChatRowTakesKeptFailure(slot.message, slot.receipt !== undefined)
  )
}

function workRunRow(
  slot: NativeChatTranscriptSlot,
  index: number,
  slots: readonly NativeChatTranscriptSlot[]
): NativeChatWorkRunRow {
  if (slot.kind !== 'message') {
    return { member: null, draws: true, scope: undefined }
  }
  return {
    member: slot.drawsMessage
      ? // The live line owns the open thought.
        (nativeChatWorkRunMember(slot.message, slot.receipt !== undefined, false) ??
        (takesKeptFailure(slot, slots[index + 1]) ? 'lead' : null))
      : null,
    draws: true,
    scope: `${agentJournalItemSubagentId(slot.message)}:${slot.turnKey}:${slot.section !== undefined}`
  }
}

function workRunSlot(
  members: readonly NativeChatMessageSlot[],
  headIsLead: boolean,
  typography: NativeChatRowTypography | undefined
): NativeChatMessageSlot {
  const head = members[0]!
  // A turn's bar sits on its first row and its rollup on its last, so the run takes each from there.
  const { turnDiff, openedPullRequests, endsBlock } = members.at(-1)!
  return {
    ...head,
    workRun: members.map((member) => member.message),
    trailingRun: members.some((member) => member.trailingRun),
    turnDiff,
    openedPullRequests,
    endsBlock,
    estimatedHeight: estimateNativeChatRowHeight(
      members.every(({ message }) => isNativeChatThought(message))
        ? nativeChatRowContentMetrics(head.message, typography)
        : nativeChatWorkRunContentMetrics(
            nativeChatRowContentMetrics(head.message, typography),
            headIsLead
          ),
      {
        hasReceipt: false,
        hasStatus: head.status !== undefined,
        hasTurnDiff: turnDiff !== undefined,
        turnDiffFileCount: turnDiff?.files.length,
        hasOpenedPullRequests: (openedPullRequests?.length ?? 0) > 0
      },
      typography
    )
  }
}

export function nativeChatTranscriptWorkRuns(
  slots: readonly NativeChatTranscriptSlot[],
  typography?: NativeChatRowTypography,
  shownPauses: NativeChatShownPauses = new Map()
): NativeChatTranscriptSlot[] {
  const rows = slots.map(workRunRow)
  const idAt = (index: number): string => {
    const slot = slots[index]
    return slot?.kind === 'message' ? slot.message.id : ''
  }
  const spans = nativeChatWorkRunSpans(rows, (above, below) =>
    nativeChatSharesPause(shownPauses, idAt(above), idAt(below))
  )
  if (spans.length === 0) {
    return [...slots]
  }
  const runAt = new Map<number, NativeChatMessageSlot[]>()
  const joined = new Set<number>()
  for (const span of spans) {
    runAt.set(
      span[0]!,
      span.flatMap((index) => {
        const slot = slots[index]
        return slot?.kind === 'message' ? [slot] : []
      })
    )
    for (const index of span.slice(1)) {
      joined.add(index)
    }
  }
  const result: NativeChatTranscriptSlot[] = []
  for (const [index, slot] of slots.entries()) {
    const members = runAt.get(index)
    if (members) {
      result.push(workRunSlot(members, rows[index]?.member === 'lead', typography))
    } else if (!joined.has(index)) {
      result.push(slot)
    }
  }
  return result
}
