import {
  nativeChatLiveTurnAnswered,
  nativeChatUnansweredPrompt
} from '../../../../../../src/shared/native-chat/transcript/row-content/native-chat-live-line'
import {
  isBackgroundTaskBlock,
  isToolCallBlock,
  type NativeChatBackgroundTaskBlock,
  type NativeChatMessage
} from '../../../../../../src/shared/native-chat/native-chat-types'
import type { NativeChatLiveLine } from '../../../../../../src/shared/native-chat/transcript/row-content/native-chat-live-line'
import { nativeChatReasoningDisclosureKey } from '../../../../../../src/shared/native-chat/transcript/row-content/native-chat-reasoning-row'
import { deriveNativeChatRowContent } from '../../../../../../src/shared/native-chat/transcript/row-content/native-chat-row-content'
import { hasNativeChatBackgroundWait } from '../../../../../../src/shared/native-chat/transcript/turns/native-chat-background-wait-status'
import { isSettledBackgroundTaskState } from '../../../../../../src/shared/native-chat/input/task-lists/native-chat-background-task-row'

export type LiveLineExtras = {
  reasoningExpanded: boolean
  /** Nothing has answered the person's newest message yet: the line names the agent. */
  awaitsAgent: boolean
  /** A question, ask or permission is open: the line says so instead of counting up. */
  waitingOnYou: boolean
  /** The live run above already names the step, so the line says only its clock. */
  repeatsRun: boolean
  /** The agent has answered and only its background work runs: the line says what it waits on. */
  waitingOnTasks: MobileNativeChatWaitingOnTasks | null
}

type MobileNativeChatWaitingOnTasks = { count: number; commands: boolean }

/** The line draws while the host holds the opening send, before its turn record (as desktop). */
export function mobileLiveLineGate(
  enabled: boolean,
  isWorking: boolean,
  active: unknown,
  rows: readonly NativeChatMessage[],
  liveTurnKey: string | undefined,
  turnKeys: readonly (string | undefined)[]
): { working: boolean; awaitsAgent: boolean } {
  // The live turn is scanned only while the person's message is the newest row, never on a streamed frame.
  const prompt = enabled
    ? nativeChatUnansweredPrompt(rows, () =>
        nativeChatLiveTurnAnswered(rows, liveTurnKey, turnKeys)
      )
    : undefined
  return {
    // The host's working state alone, so Stop always ends the line.
    working: isWorking && (!enabled || active !== null || prompt !== undefined),
    awaitsAgent: prompt !== undefined
  }
}

/** When the agent's last words close the list and only background work still runs, the bare
 *  "Working…" would be wrong: the agent waits on that work. Null otherwise. */
function mobileNativeChatWaitingOnTasks(
  line: NativeChatLiveLine | null,
  awaitsAgent: boolean,
  rows: readonly NativeChatMessage[],
  listMessages: readonly NativeChatMessage[]
): MobileNativeChatWaitingOnTasks | null {
  if (
    !line ||
    awaitsAgent ||
    line.reasoning ||
    line.thinking ||
    line.stopping ||
    line.retry ||
    hasNativeChatBackgroundWait(line.backgroundWait) ||
    line.activityText?.trim()
  ) {
    return null
  }
  const last = listMessages.at(-1)
  if (last?.role !== 'assistant' || !deriveNativeChatRowContent(last.blocks).hasText) {
    return null
  }
  // A step of the agent's own still running in this turn means it isn't only waiting.
  const turnStart = listMessages.findLastIndex((row) => row.role === 'user') + 1
  const stepRuns = listMessages
    .slice(turnStart)
    .some((row) => row.blocks.some((block) => isToolCallBlock(block) && block.state === 'running'))
  if (stepRuns) {
    return null
  }
  // A task's newest record is its state.
  const tasks = new Map<string, NativeChatBackgroundTaskBlock>()
  for (const row of rows) {
    for (const block of row.blocks) {
      if (isBackgroundTaskBlock(block)) {
        tasks.set(block.taskId, block)
      }
    }
  }
  const running = [...tasks.values()].filter((task) => !isSettledBackgroundTaskState(task.state))
  return running.length > 0
    ? { count: running.length, commands: running.every((task) => task.kind === 'command') }
    : null
}

/** The live line as the list draws it, or null when none draws. */
export function mobileNativeChatLiveLineView(
  line: NativeChatLiveLine | null,
  facts: {
    awaitsAgent: boolean
    waitingOnYou: boolean
    repeatsRun: boolean
    expandedReasoning: ReadonlySet<string>
    rows: readonly NativeChatMessage[]
    listMessages: readonly NativeChatMessage[]
  }
): (NativeChatLiveLine & LiveLineExtras) | null {
  if (!line) {
    return null
  }
  return {
    ...line,
    awaitsAgent: facts.awaitsAgent,
    waitingOnYou: facts.waitingOnYou,
    repeatsRun: facts.repeatsRun,
    waitingOnTasks: facts.waitingOnYou
      ? null
      : mobileNativeChatWaitingOnTasks(line, facts.awaitsAgent, facts.rows, facts.listMessages),
    reasoningExpanded:
      line.reasoning !== null &&
      facts.expandedReasoning.has(nativeChatReasoningDisclosureKey(line.reasoning.message.id))
  }
}
