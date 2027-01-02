// Generic ACP subagent support: Orca child-session notifications and standard Task/Agent tool calls.

import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { isPlainRecord } from '#shared/validation/plain-record'
import type { AgentJournalToolCallItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { AGENT_CHILD_WORK_LAST_MESSAGE_MAX_LENGTH } from '#shared/agent-status/child-work/agent-status-child-work'
import { normalizeChildWorkText } from '#shared/agent-status/child-work/agent-status-child-work-value-guards'
import type { NativeChatSubagentState } from '#shared/native-chat/native-chat-types'
import type { ToolCallUpdate } from '../generated/acp-protocol.generated'
import { readAcpSessionEvent } from '../protocol/acp-session-events'
import type { AcpDialectNotification, AcpSubagentUpdate } from './acp-dialect'

export const ORCA_CHILD_SESSION_CAPABILITY = 'orca/child-session-updates'
export const ORCA_CHILD_UPDATE_METHOD = 'orca/session/child_update'

const idSchema = lazyZodSchema(() => z.string().trim().min(1))
const tokenCountSchema = lazyZodSchema(() => z.number().int().nonnegative())

const childBaseSchema = lazyZodSchema(() =>
  z.looseObject({
    rootSessionId: idSchema,
    childSessionId: idSchema,
    parentSessionId: idSchema.optional().catch(undefined),
    label: z.string().optional().catch(undefined),
    title: z.string().optional().catch(undefined),
    _meta: z.looseObject({ isReplay: z.boolean().optional() }).nullish().catch(undefined)
  })
)

const childReportSchema = lazyZodSchema(() =>
  z.discriminatedUnion('type', [
    childBaseSchema.extend({
      type: z.literal('status'),
      state: z.string().optional().catch(undefined),
      status: z.string().optional().catch(undefined),
      started: z.boolean().optional().catch(undefined),
      tokens: tokenCountSchema.optional().catch(undefined),
      error: z
        .union([z.string(), z.looseObject({ message: z.string() })])
        .optional()
        .catch(undefined)
    }),
    childBaseSchema.extend({
      type: z.literal('update'),
      update: z.looseObject({ sessionUpdate: z.string() })
    })
  ])
)

const CHILD_STATES: ReadonlyMap<string, NativeChatSubagentState> = new Map([
  ['created', 'working'],
  ['running', 'working'],
  ['working', 'working'],
  ['idle', 'idle'],
  ['completed', 'completed'],
  ['failed', 'failed'],
  ['error', 'failed'],
  ['interrupted', 'stopped'],
  ['cancelled', 'stopped'],
  ['canceled', 'stopped'],
  ['aborted', 'stopped'],
  ['stopped', 'stopped'],
  ['unverifiable', 'unverifiable']
] satisfies [string, NativeChatSubagentState][])

/** Parses `orca/session/child_update` (and `_`-prefixed) child-session reports for generic ACP agents. */
export function genericAcpSubagentNotification(
  method: string,
  params: unknown
): AcpDialectNotification | undefined {
  if (method.replace(/^_/, '') !== ORCA_CHILD_UPDATE_METHOD) {
    return undefined
  }
  const parsed = childReportSchema.safeParse(params)
  if (!parsed.success) {
    return { disposition: 'ignore' }
  }
  const report = parsed.data
  const label = report.label?.trim() || report.title?.trim() || undefined
  const parentAgentId =
    report.parentSessionId && report.parentSessionId !== report.rootSessionId
      ? report.parentSessionId
      : undefined
  const identity = {
    rootSessionId: report.rootSessionId,
    agentId: report.childSessionId,
    ...(parentAgentId ? { parentAgentId } : {}),
    ...(label ? { label } : {})
  }
  const replay = report._meta?.isReplay === true ? { replay: true } : {}
  if (report.type === 'status') {
    const rawState = (report.state ?? report.status)?.trim().toLowerCase()
    const state = rawState ? CHILD_STATES.get(rawState) : undefined
    if (!state) {
      return { disposition: 'ignore' }
    }
    const started =
      report.started === true || rawState === 'running' ? { started: true as const } : {}
    const rawError = typeof report.error === 'string' ? report.error : report.error?.message
    const error =
      state === 'failed'
        ? normalizeChildWorkText(rawError, AGENT_CHILD_WORK_LAST_MESSAGE_MAX_LENGTH)
        : undefined
    return {
      disposition: 'map',
      ...replay,
      child: {
        ...identity,
        state,
        ...started,
        ...(report.tokens !== undefined && report.tokens > 0 ? { tokens: report.tokens } : {}),
        ...(error ? { error } : {})
      }
    }
  }
  const event = readAcpSessionEvent({
    sessionId: report.rootSessionId,
    update: report.update
  })
  return event?.kind === 'known'
    ? { disposition: 'map', ...replay, child: { ...identity, update: event.notification } }
    : { disposition: 'ignore' }
}

const SUBAGENT_TOOL_NAMES = new Set(['Task', 'Agent'])
const INTERRUPTED_RE =
  /^(?:Tool execution (?:cancelled by user|was interrupted)|Cancelled|Interrupted|Aborted)\b/i

const subagentMetaSchema = lazyZodSchema(() =>
  z.looseObject({
    subagent_session_info: z.looseObject({ label: z.string().optional() }).optional(),
    subagent: z.looseObject({ label: z.string().optional(), id: z.string().optional() }).optional(),
    claudeCode: z.looseObject({ toolName: z.string().optional() }).optional()
  })
)

const subagentInputSchema = lazyZodSchema(() =>
  z.looseObject({
    description: z.string().optional(),
    subagent_type: z.string().optional(),
    prompt: z.string().optional()
  })
)

function extractReplyText(rawOutput: unknown): string | undefined {
  if (typeof rawOutput === 'string') {
    const trimmed = rawOutput.trim()
    return trimmed.length > 0 ? trimmed : undefined
  }
  if (!isPlainRecord(rawOutput)) {
    return undefined
  }
  for (const key of ['text', 'output', 'content', 'result', 'message']) {
    const value = rawOutput[key]
    if (typeof value === 'string' && value.trim().length > 0) {
      return value.trim()
    }
  }
  return undefined
}

function extractContentText(content: ToolCallUpdate['content']): string | undefined {
  if (!content?.length) {
    return undefined
  }
  const parts: string[] = []
  let prevWasText = false
  for (const block of content) {
    if (block.type === 'content' && block.content.type === 'text') {
      if (prevWasText) {
        parts[parts.length - 1] += block.content.text
      } else {
        parts.push(block.content.text)
      }
      prevWasText = true
      continue
    }
    prevWasText = false
  }
  const joined = parts.length ? parts.join('\n').trim() : ''
  return joined.length > 0 ? joined : undefined
}

function firstNonEmpty(values: readonly (string | undefined)[]): string | undefined {
  for (const value of values) {
    const trimmed = value?.trim()
    if (trimmed) {
      return trimmed
    }
  }
  return undefined
}

/** Recognizes explicit subagent tool metadata and standard Task/Agent subagent calls in generic ACP. */
export function genericToolSubagents(
  update: ToolCallUpdate,
  tool: AgentJournalToolCallItem,
  context?: { pending?: boolean; rememberedSubagentId?: string }
): AcpSubagentUpdate[] {
  const meta = subagentMetaSchema.safeParse(update._meta).data
  const hasExplicitMeta = Boolean(meta?.subagent_session_info || meta?.subagent)
  const effectiveToolName = meta?.claudeCode?.toolName ?? tool.name
  const input = subagentInputSchema.safeParse(tool.input).data
  const hasSubagentInput = Boolean(
    firstNonEmpty([input?.subagent_type, input?.description, input?.prompt])
  )
  if (
    !hasExplicitMeta &&
    !context?.rememberedSubagentId &&
    !(SUBAGENT_TOOL_NAMES.has(effectiveToolName) && hasSubagentInput)
  ) {
    return []
  }

  const id = firstNonEmpty([meta?.subagent?.id, context?.rememberedSubagentId]) ?? update.toolCallId
  const output = extractReplyText(update.rawOutput) ?? extractContentText(update.content)
  if (update.status === 'failed') {
    if (output && INTERRUPTED_RE.test(output)) {
      return [{ id, state: 'stopped', knownOnly: true }]
    }
    return [{ id, state: 'failed', knownOnly: true, ...(output ? { error: output } : {}) }]
  }
  if (update.status === 'completed') {
    return [{ id, state: 'completed', ...(output ? { reply: output } : {}) }]
  }
  // Pending calls (including status-less partial updates before approval) have not started yet.
  const isPending = context?.pending ?? update.status === 'pending'
  if (isPending && !hasExplicitMeta) {
    return []
  }
  const label = firstNonEmpty([
    meta?.subagent?.label,
    meta?.subagent_session_info?.label,
    input?.description,
    input?.subagent_type
  ])
  return [{ id, state: 'working', stoppable: false, ...(label ? { label } : {}) }]
}
