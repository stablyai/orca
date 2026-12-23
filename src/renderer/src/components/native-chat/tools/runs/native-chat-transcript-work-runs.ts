// Combine calls/thoughts after slot selection so every intervening visible row ends the run.

import { agentJournalItemSubagentId } from '../../../../../../shared/agent-session/journal/agent-session-journal-producer'
import type {
  NativeChatMessage,
  NativeChatToolCallBlock
} from '../../../../../../shared/native-chat/native-chat-types'
import { deriveNativeChatRowContent } from '../../../../../../shared/native-chat/transcript/row-content/native-chat-row-content'
import { isShellActivityToolCall } from '../../../../../../shared/native-chat/tools/native-chat-tool-icon'
import {
  nativeChatWorkRunMember,
  nativeChatWorkRunSpans,
  type NativeChatWorkRunRow
} from '../../../../../../shared/native-chat/transcript/folding/native-chat-work-run'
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

function workRunRow(slot: NativeChatTranscriptSlot): NativeChatWorkRunRow {
  if (slot.kind !== 'message') {
    return { member: null, draws: true, scope: undefined }
  }
  return {
    member: slot.drawsMessage
      ? // The live line owns the open thought.
        nativeChatWorkRunMember(slot.message, slot.receipt !== undefined, false)
      : null,
    draws: true,
    scope: `${agentJournalItemSubagentId(slot.message)}:${slot.turnKey}`
  }
}

/** ACP closes a command and reports its output on a same-id task, alongside a fallback sentence. */
function commandTask(slot: NativeChatMessageSlot) {
  if (
    !slot.drawsMessage ||
    slot.receipt ||
    slot.status ||
    slot.turnDiff ||
    slot.openedPullRequests ||
    slot.message.role !== 'system'
  ) {
    return undefined
  }
  // Only the journal's exact fallback twin may disappear with the task.
  const { backgroundTasks, prose, tools, subagentGroups } = deriveNativeChatRowContent(
    slot.message.blocks
  )
  const [task] = backgroundTasks
  return backgroundTasks.length === 1 &&
    !prose.length &&
    !tools.length &&
    !subagentGroups.length &&
    task?.kind === 'command' &&
    task.taskId === task.parentToolUseId
    ? task
    : undefined
}

/** Match only within the current visible run. A working sibling stays in place while
 * another command's completion can still join the call above both tasks. */
function workRunRows(
  slots: readonly NativeChatTranscriptSlot[],
  tasks: Map<NativeChatMessageSlot, NativeChatMessage[]>
): NativeChatWorkRunRow[] {
  const pending = new Map<
    string,
    { call: NativeChatToolCallBlock; slot: NativeChatMessageSlot } | null
  >()
  let scope: string | undefined
  return slots.map((slot) => {
    const row = workRunRow(slot)
    if (slot.kind !== 'message' || !slot.activeTurnIsWorking || slot.turnKey === undefined) {
      if (pending.size) {
        pending.clear()
      }
      return row
    }
    if (row.scope !== scope || row.member === 'lead') {
      pending.clear()
      scope = row.scope
    }
    if (row.member === 'tool' || row.member === 'lead') {
      for (const block of slot.message.blocks) {
        if (block.type === 'tool-call' && block.callId) {
          pending.set(block.callId, pending.has(block.callId) ? null : { call: block, slot })
        } else if (block.type === 'tool-result') {
          // A positional result may have consumed any candidate.
          if (block.callId === undefined) {
            pending.clear()
          } else {
            pending.delete(block.callId)
          }
        }
      }
    } else if (row.member === null && pending.size) {
      const task = commandTask(slot)
      const owner = task && pending.get(task.taskId)
      if (!task || !owner) {
        pending.clear()
      } else {
        pending.delete(task.taskId)
        if (
          task.state === 'done' &&
          !task.error &&
          !task.outputFile &&
          owner.call.state === 'completed' &&
          isShellActivityToolCall(owner.call)
        ) {
          row.draws = false
          const group = tasks.get(owner.slot) ?? [owner.slot.message]
          group.push(slot.message)
          tasks.set(owner.slot, group)
        }
      }
    }
    return row
  })
}

function workRunSlot(
  members: readonly NativeChatMessageSlot[],
  tasks: ReadonlyMap<NativeChatMessageSlot, NativeChatMessage[]>,
  headIsLead: boolean,
  typography: NativeChatRowTypography | undefined
): NativeChatMessageSlot {
  const head = members[0]!
  // A turn's bar sits on its first row and its rollup on its last, so the run takes each from there.
  const { turnDiff, openedPullRequests } = members.at(-1)!
  return {
    ...head,
    workRun: members.flatMap((member) => tasks.get(member) ?? member.message),
    trailingRun: members.some((member) => member.trailingRun),
    turnDiff,
    openedPullRequests,
    estimatedHeight: estimateNativeChatRowHeight(
      nativeChatWorkRunContentMetrics(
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
  typography?: NativeChatRowTypography
): NativeChatTranscriptSlot[] {
  const tasks = new Map<NativeChatMessageSlot, NativeChatMessage[]>()
  const rows = workRunRows(slots, tasks)
  const spans = nativeChatWorkRunSpans(rows)
  if (spans.length === 0 && !tasks.size) {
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
    if (joined.has(index) || !rows[index]?.draws) {
      continue
    }
    const members =
      runAt.get(index) ?? (slot.kind === 'message' && tasks.has(slot) ? [slot] : undefined)
    if (members) {
      result.push(workRunSlot(members, tasks, rows[index]?.member === 'lead', typography))
    } else {
      result.push(slot)
    }
  }
  return result
}
