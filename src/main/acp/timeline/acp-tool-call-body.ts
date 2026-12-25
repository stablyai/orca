import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import type { AgentJournalToolCallItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import {
  boundToolInput,
  JOURNAL_RUNNING_PREVIEW_LIMITS,
  journalToolPayload
} from '../../native-chat/agent-session-journal/item-lifecycle/journal-payload-bounds'
import type { ToolCallUpdate } from '../generated/acp-protocol.generated'

const rawExitCodeSchema = lazyZodSchema(() => z.looseObject({ exitCode: z.number().int().safe() }))

// A pending call is waiting to start, often on a person's approval.
export type ToolSnapshot = {
  body: AgentJournalToolCallItem
  turn?: string
  pending?: true
  execute?: true
  startedAt?: number
}

type ToolCallState = AgentJournalToolCallItem['state']

/** An update whose status is missing or unknown leaves the call as it was. */
export function toolCallState(
  status: ToolCallUpdate['status'],
  previous: ToolSnapshot | undefined
): ToolCallState {
  if (status === 'completed') {
    return 'completed'
  }
  if (status === 'failed') {
    return 'failed'
  }
  if (status === 'pending' || status === 'in_progress') {
    return 'running'
  }
  return previous?.body.state ?? 'running'
}

/** A running call saves only a preview of its input, kept while updates do not restate the input. */
export function toolCallInput(
  input: unknown,
  supplied: boolean,
  state: ToolCallState,
  previous: ToolSnapshot | undefined
): AgentJournalToolCallItem['input'] {
  if (input === undefined) {
    return previous?.body.input ?? null
  }
  if (state !== 'running') {
    return input
  }
  return !supplied && previous
    ? previous.body.input
    : boundToolInput(input, JOURNAL_RUNNING_PREVIEW_LIMITS)
}

export function toolCallExitCode(rawOutput: unknown): Pick<AgentJournalToolCallItem, 'exitCode'> {
  const exitCode = rawExitCodeSchema.safeParse(rawOutput).data?.exitCode
  return exitCode === undefined ? {} : { exitCode }
}

export function toolCallOutput(
  output: string | undefined,
  supplied: boolean,
  state: ToolCallState,
  previous: ToolSnapshot | undefined
): Pick<AgentJournalToolCallItem, 'output'> {
  const saved = previous?.body.output
  const running = state === 'running'
  if (saved && (output === undefined || (running && !supplied))) {
    return { output: saved }
  }
  return output === undefined ? {} : { output: journalToolPayload(output, running) }
}
