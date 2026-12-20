// OpenCode reports each subagent as a child session once the client opts in (2.x recordings).

import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import type { AgentJournalToolCallItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { AGENT_CHILD_WORK_LAST_MESSAGE_MAX_LENGTH } from '../../../shared/agent-status/child-work/agent-status-child-work'
import { normalizeChildWorkText } from '../../../shared/agent-status/child-work/agent-status-child-work-value-guards'
import type { NativeChatSubagentState } from '../../../shared/native-chat/native-chat-types'
import type { ToolCallUpdate } from '../generated/acp-protocol.generated'
import { readAcpSessionEvent } from '../protocol/acp-session-events'
import { acpSubagentOutcome } from '../timeline/acp-subagents'
import type { AcpDialectNotification, AcpSubagentUpdate } from './acp-dialect'

export const OPENCODE_CHILD_SESSION_CAPABILITY = 'opencode/child-session-updates'
const CHILD_UPDATE_METHOD = 'opencode/session/child_update'

const idSchema = lazyZodSchema(() => z.string().trim().min(1))
const childSchema = lazyZodSchema(() =>
  z.looseObject({
    rootSessionId: idSchema,
    childSessionId: idSchema,
    parentSessionId: idSchema,
    title: z.string().optional().catch(undefined),
    _meta: z.looseObject({ isReplay: z.boolean().optional() }).nullish().catch(undefined)
  })
)
const reportSchema = lazyZodSchema(() =>
  z.discriminatedUnion('type', [
    childSchema.extend({
      type: z.literal('status'),
      status: z.string(),
      error: z.looseObject({ message: z.string() }).optional().catch(undefined)
    }),
    childSchema.extend({
      type: z.literal('update'),
      update: z.looseObject({ sessionUpdate: z.string() })
    })
  ])
)

// Map lookups avoid treating __proto__ as a recognized state.
const CHILD_STATES: ReadonlyMap<string, NativeChatSubagentState> = new Map([
  ['created', 'working'],
  ['running', 'working'],
  ['completed', 'completed'],
  ['failed', 'failed'],
  ['interrupted', 'stopped'],
  ['cancelled', 'stopped'],
  ['aborted', 'stopped']
] satisfies [string, NativeChatSubagentState][])

// OpenCode prefixes a child's tool titles with the child's title; its own section names it already.
function ownTitle<T extends { sessionUpdate: string }>(update: T, title: string | undefined): T {
  const prefix = title ? `${title}: ` : undefined
  return prefix &&
    (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update') &&
    'title' in update &&
    typeof update.title === 'string' &&
    update.title.startsWith(prefix)
    ? { ...update, title: update.title.slice(prefix.length) }
    : update
}

const cancelInputSchema = lazyZodSchema(() => z.object({ ids: z.array(z.string()) }))
const toolSubagentOutputSchema = lazyZodSchema(() =>
  z.looseObject({
    metadata: z
      .looseObject({
        sessionID: idSchema.optional().catch(undefined),
        sessionId: idSchema.optional().catch(undefined),
        status: z.string().optional().catch(undefined)
      })
      .optional()
      .catch(undefined),
    error: z.string().optional().catch(undefined)
  })
)

function quietlyCancelledSubagents(
  update: ToolCallUpdate,
  tool: AgentJournalToolCallItem
): AcpSubagentUpdate[] {
  const input = cancelInputSchema.safeParse(tool.input).data
  const [part] = update.content ?? []
  if (
    !input ||
    update.content?.length !== 1 ||
    part?.type !== 'content' ||
    part.content.type !== 'text'
  ) {
    return []
  }
  const lines = part.content.text.split('\n')
  const ids = [...new Set(input.ids)]
  if (lines.length !== ids.length) {
    return []
  }
  return ids.flatMap((id, i) =>
    lines[i] === `Cancelled ${id}.` ? [{ id, state: 'stopped' as const, knownOnly: true }] : []
  )
}

/** Reconcile terminal parent `subagent` / `cancel` tool results when child_update endings are omitted. */
export function opencodeToolSubagents(
  update: ToolCallUpdate,
  tool: AgentJournalToolCallItem
): AcpSubagentUpdate[] {
  if (update.status !== 'completed' && update.status !== 'failed') {
    return []
  }
  if (tool.name === 'cancel' && update.status === 'completed') {
    return quietlyCancelledSubagents(update, tool)
  }
  const parsed = toolSubagentOutputSchema.safeParse(update.rawOutput)
  if (!parsed.success) {
    return []
  }
  const { metadata } = parsed.data
  const id = metadata?.sessionID ?? metadata?.sessionId
  const status = metadata?.status?.trim().toLowerCase()
  const state = status === undefined ? undefined : CHILD_STATES.get(status)
  if (!id || !state || acpSubagentOutcome(state) === undefined) {
    return []
  }
  const error =
    state === 'failed'
      ? normalizeChildWorkText(parsed.data.error, AGENT_CHILD_WORK_LAST_MESSAGE_MAX_LENGTH)
      : undefined
  return [{ id, state, knownOnly: true, ...(error ? { error } : {}) }]
}

/** A child's status or one of its own frames; nested children name their parent child. */
export function openCodeChildUpdate(
  method: string,
  params: unknown
): AcpDialectNotification | undefined {
  if (method.replace(/^_/, '') !== CHILD_UPDATE_METHOD) {
    return undefined
  }
  const parsed = reportSchema.safeParse(params)
  if (!parsed.success) {
    return { disposition: 'ignore' }
  }
  const report = parsed.data
  const { rootSessionId, childSessionId, parentSessionId, title, _meta } = report
  const label = title?.trim()
  const identity = {
    rootSessionId,
    agentId: childSessionId,
    ...(parentSessionId === rootSessionId ? {} : { parentAgentId: parentSessionId }),
    ...(label ? { label } : {})
  }
  const replay = _meta?.isReplay === true ? { replay: true } : {}
  if (report.type === 'status') {
    const state = CHILD_STATES.get(report.status)
    const started = report.status === 'running' ? { started: true as const } : {}
    const error =
      state === 'failed'
        ? normalizeChildWorkText(report.error?.message, AGENT_CHILD_WORK_LAST_MESSAGE_MAX_LENGTH)
        : undefined
    return state
      ? {
          disposition: 'map',
          ...replay,
          child: { ...identity, state, ...started, ...(error ? { error } : {}) }
        }
      : { disposition: 'ignore' }
  }
  const event = readAcpSessionEvent({
    sessionId: rootSessionId,
    update: ownTitle(report.update, title)
  })
  return event?.kind === 'known'
    ? { disposition: 'map', ...replay, child: { ...identity, update: event.notification } }
    : { disposition: 'ignore' }
}
