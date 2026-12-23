// OpenCode reports each subagent as a child session once the client opts in (2.x recordings).

import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { AGENT_CHILD_WORK_LAST_MESSAGE_MAX_LENGTH } from '../../../shared/agent-status/child-work/agent-status-child-work'
import { normalizeChildWorkText } from '../../../shared/agent-status/child-work/agent-status-child-work-value-guards'
import type { NativeChatSubagentState } from '../../../shared/native-chat/native-chat-types'
import { readAcpSessionEvent } from '../protocol/acp-session-events'
import type { AcpDialectNotification } from './acp-dialect'

export const OPENCODE_CHILD_SESSION_CAPABILITY = 'opencode/child-session-updates'
const CHILD_UPDATE_METHOD = 'opencode/session/child_update'
/** Orca's own: what the connection read about a child from OpenCode's store. Never sent to OpenCode. */
export const OPENCODE_CHILD_FACTS_METHOD = 'orca/opencode/child_facts'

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

const factsSchema = lazyZodSchema(() =>
  z.object({
    rootSessionId: idSchema,
    childSessionId: idSchema,
    model: z.string().optional(),
    effort: z.string().optional(),
    totalTokens: z.number().optional()
  })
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

/** A child's status or one of its own frames; nested children name their parent child. */
export function openCodeChildUpdate(
  method: string,
  params: unknown
): AcpDialectNotification | undefined {
  if (method === OPENCODE_CHILD_FACTS_METHOD) {
    const read = factsSchema.safeParse(params)
    if (!read.success) {
      return { disposition: 'ignore' }
    }
    const { rootSessionId, childSessionId, ...facts } = read.data
    return { disposition: 'map', child: { rootSessionId, agentId: childSessionId, facts } }
  }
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

/** The child whose stored facts may have changed: it moved on, or started a tool. */
export function openCodeChildToDescribe(
  method: string,
  params: unknown
): { rootSessionId: string; childSessionId: string } | undefined {
  if (method.replace(/^_/, '') !== CHILD_UPDATE_METHOD) {
    return undefined
  }
  const report = reportSchema.safeParse(params).data
  if (!report || report._meta?.isReplay === true) {
    return undefined
  }
  const changed =
    report.type === 'status'
      ? report.status !== 'created' && CHILD_STATES.has(report.status)
      : report.update.sessionUpdate === 'tool_call'
  const { rootSessionId, childSessionId } = report
  return changed ? { rootSessionId, childSessionId } : undefined
}
