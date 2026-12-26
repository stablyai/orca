// OMP reports its task subagents on the task call: `details.progress` while they run, and
// `details.results` once the blocking ones return. Its ids are unique within a session.
// Background subagents keep reporting on the call after it returned, in updates that no longer
// name the tool, so the task call is known by its details instead. Only a `wait` result has their reply.

import { z } from 'zod'
import type { NativeChatSubagentState } from '#shared/native-chat/native-chat-types'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import type { AgentJournalToolCallItem } from '#shared/agent-session/journal/agent-session-journal-types'
import type { ToolCallUpdate } from '../generated/acp-protocol.generated'
import type { AcpSubagentUpdate } from './acp-dialect'

const idSchema = lazyZodSchema(() => z.string().trim().min(1))
const tokenCount = lazyZodSchema(() => z.number().int().nonnegative())
const progressSchema = lazyZodSchema(() =>
  z.looseObject({
    id: idSchema,
    status: z.string(),
    description: z.string().optional(),
    tokens: tokenCount.optional()
  })
)
const resultSchema = lazyZodSchema(() =>
  z.looseObject({
    id: idSchema,
    description: z.string().optional(),
    exitCode: z.number().int(),
    output: z.string().optional(),
    error: z.string().optional(),
    aborted: z.boolean().optional(),
    tokens: tokenCount.optional()
  })
)
const settledTaskJobSchema = lazyZodSchema(() =>
  z.looseObject({
    id: idSchema,
    // A job id taken twice gets a suffix; this one stays the subagent's.
    agentUrlId: idSchema.optional(),
    type: z.literal('task'),
    status: z.enum(['completed', 'failed']),
    resultText: z.string().optional(),
    errorText: z.string().optional()
  })
)
const toolOutputSchema = lazyZodSchema(() =>
  z.looseObject({
    details: z.looseObject({
      projectAgentsDir: z.string().nullable().optional(),
      progress: z.array(z.unknown()).optional(),
      results: z.array(z.unknown()).optional(),
      op: z.string().optional(),
      jobs: z.array(z.unknown()).optional()
    })
  })
)

// Map lookups avoid treating __proto__ as a recognized state.
const PROGRESS_STATES: ReadonlyMap<string, NativeChatSubagentState> = new Map([
  ['pending', 'working'],
  ['running', 'working'],
  ['completed', 'completed'],
  ['failed', 'failed'],
  ['aborted', 'stopped']
] satisfies [string, NativeChatSubagentState][])

function described(
  id: string,
  description: string | undefined,
  tokens: number | undefined
): AcpSubagentUpdate {
  // A cancelled run can report zero; keep the running total.
  return { id, label: description?.trim() || id, ...(tokens ? { tokens } : {}) }
}

function progressUpdate(value: unknown): AcpSubagentUpdate[] {
  const progress = progressSchema.safeParse(value)
  if (!progress.success) {
    return []
  }
  const { id, status, description, tokens } = progress.data
  const state = PROGRESS_STATES.get(status)
  return state ? [{ ...described(id, description, tokens), state }] : []
}

function resultUpdate(value: unknown): AcpSubagentUpdate[] {
  const result = resultSchema.safeParse(value)
  if (!result.success) {
    return []
  }
  const { id, description, exitCode, output, error, aborted, tokens } = result.data
  const update = described(id, description, tokens)
  if (aborted) {
    return [{ ...update, state: 'stopped' }]
  }
  const reply = output?.trim()
  if (error || exitCode !== 0) {
    const detail = error?.trim() || reply
    return [{ ...update, state: 'failed', ...(detail ? { error: detail } : {}) }]
  }
  // The task call's own output already shows the reply, so it stays off the timeline.
  return [{ ...update, state: 'completed', ...(reply ? { reply } : {}) }]
}

// OMP wraps the text for its model (prompts/tools/task-summary.md); an error precedes the output.
function taskResultText(text: string): string {
  const body = text.startsWith('<task-result')
    ? /<(error|output|preview)(?:\s[^>]*)?>([\s\S]*?)<\/\1>/.exec(text)?.[2]
    : undefined
  return (body ?? text).trim()
}

function settledJobUpdate(value: unknown): AcpSubagentUpdate[] {
  const job = settledTaskJobSchema.safeParse(value).data
  const text = taskResultText(job?.resultText ?? job?.errorText ?? '')
  if (!job || !text) {
    return []
  }
  const { agentUrlId, id, status } = job
  return [
    {
      id: agentUrlId ?? id,
      state: status,
      knownOnly: true,
      ...(status === 'failed' ? { error: text } : { reply: text })
    }
  ]
}

export function ompToolSubagents(
  update: ToolCallUpdate,
  _tool: AgentJournalToolCallItem,
  sessionId: string
): AcpSubagentUpdate[] {
  // A chat outlives an OMP session, and the next session can give out the same ids again.
  return sessionSubagents(update).map((subagent) => ({
    ...subagent,
    id: `${sessionId}:${subagent.id}`
  }))
}

function sessionSubagents(update: ToolCallUpdate): AcpSubagentUpdate[] {
  const details = toolOutputSchema.safeParse(update.rawOutput).data?.details
  if (details?.op === 'wait') {
    return (details.jobs ?? []).flatMap(settledJobUpdate)
  }
  if (details?.projectAgentsDir === undefined) {
    return []
  }
  // A call with blocking and background subagents repeats the blocking ones' `results` in `progress`.
  const ended = (details.results ?? []).flatMap(resultUpdate)
  const endedIds = new Set(ended.map(({ id }) => id))
  const progress = (details.progress ?? []).flatMap(progressUpdate)
  return [...ended, ...progress.filter(({ id }) => !endedIds.has(id))]
}
