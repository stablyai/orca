import {
  DSH_SNAPSHOT_LIMIT,
  dshTodoInput,
  isDshTodoWriteName
} from '#shared/agent-session/journal/agent-session-journal-task-list'
import type * as ids from '../../../../shared/agent-session/journal/agent-session-journal-identity'
import type { AgentJournalItemBody } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { NativeChatMessage } from '../../../../shared/native-chat/native-chat-types'
import {
  cutLongStrings,
  shortenJsonStringsToFit
} from '../../agent-session-wire/publication/history/json-string-shortening'
import { claudePhoneEditPatch } from '../../transcript-decoding/claude-edit-patch'
import type { JournalReplacementItem } from '../context-epochs/journal-epoch-replacement'
import {
  boundLegacyImportBlock,
  boundToolInput,
  type JournalPayloadLimits
} from '../item-lifecycle/journal-payload-bounds'

const MIN_DSH_TODO_BYTES = '{"content":"x","status":"pending"}'.length

function fitDshPlan(plan: Record<string, unknown>, budget: number) {
  const { todos } = plan
  if (!Array.isArray(todos)) {
    return null
  }
  if (todos.length * MIN_DSH_TODO_BYTES <= budget) {
    const fitted = shortenJsonStringsToFit(cutLongStrings(plan, budget), budget)
    if (fitted) {
      return fitted
    }
  }
  // Match handoff: prefer unfinished tasks, then restore their order without sorting the whole plan.
  const open: number[] = []
  const done: number[] = []
  for (let i = 0; i < todos.length && open.length < DSH_SNAPSHOT_LIMIT; i++) {
    const group = todos[i].status === 'completed' ? done : open
    if (group.length < DSH_SNAPSHOT_LIMIT) {
      group.push(i)
    }
  }
  const selected = open
    .concat(done)
    .slice(0, DSH_SNAPSHOT_LIMIT)
    .sort((a, b) => a - b)
    .map((i) => ({ status: todos[i].status, content: todos[i].content.trim() }))
  return shortenJsonStringsToFit(cutLongStrings({ todos: selected }, 121), budget)
}

// Imported history as journal items: the body each decoded message becomes, outside any generation.

export function replacementItem(
  message: NativeChatMessage,
  identity: ids.AgentJournalItemIdentity,
  limits: JournalPayloadLimits
): JournalReplacementItem {
  return {
    identity,
    body: legacyItemBody(
      message,
      limits,
      identity.provider === 'legacy' && identity.agent === 'dsh'
    ),
    observedAt: message.timestamp ?? undefined,
    // Imported history belongs to no active generation, even when saved rows claim to be running.
    ownerFence: 0
  }
}

export function legacyItemBody(
  message: NativeChatMessage,
  limits?: JournalPayloadLimits,
  dsh = false
): AgentJournalItemBody {
  const only = message.blocks.length === 1 ? message.blocks[0] : undefined
  if (only?.type === 'tool-call') {
    // Bound adoption before epoch publication; catch-up uses whole-batch admission.
    const input = limits ? boundToolInput(only.input, limits) : only.input
    const plan =
      dsh && input !== only.input && isDshTodoWriteName(only.name) ? dshTodoInput(only.input) : null
    const fitted = plan && limits ? fitDshPlan(plan, limits.inlineHeadBytes) : null
    return {
      kind: 'tool-call',
      name: only.name,
      input: fitted ?? input,
      ...(plan && fitted !== plan ? { taskInputShortened: true as const } : {}),
      ...(only.callId !== undefined ? { callId: only.callId } : {}),
      state: 'completed'
    }
  }
  return {
    kind: 'message',
    role: message.role,
    blocks: limits
      ? message.blocks.map((block) => {
          const bounded = boundLegacyImportBlock(block, limits, message.role)
          return bounded.type === 'tool-result' && bounded.editPatch
            ? { ...bounded, editPatch: claudePhoneEditPatch(bounded.editPatch) }
            : bounded
        })
      : message.blocks
  }
}
