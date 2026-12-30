// Parse standard ACP v1 `subagent_update` notifications (ACP RFD #1992).

import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { AGENT_CHILD_WORK_LAST_MESSAGE_MAX_LENGTH } from '#shared/agent-status/child-work/agent-status-child-work'
import { normalizeChildWorkText } from '#shared/agent-status/child-work/agent-status-child-work-value-guards'
import type { NativeChatSubagentState } from '#shared/native-chat/native-chat-types'

const idSchema = lazyZodSchema(() => z.string().trim().min(1))

const stateSchema = lazyZodSchema(() =>
  z.looseObject({
    state: z.string(),
    stopReason: z.string().nullish().catch(undefined),
    message: z.string().nullish().catch(undefined)
  })
)

const hermesMetaSchema = lazyZodSchema(() =>
  z.looseObject({
    hermes: z
      .looseObject({
        status: z.string().optional().catch(undefined),
        tool: z.string().optional().catch(undefined),
        tool_count: z.number().int().nonnegative().optional().catch(undefined)
      })
      .optional()
      .catch(undefined)
  })
)

const envelopeSchema = lazyZodSchema(() =>
  z.looseObject({
    sessionId: idSchema,
    update: z.looseObject({
      sessionUpdate: z.literal('subagent_update'),
      sessionId: idSchema,
      title: z.string().nullish().catch(undefined),
      description: z.string().nullish().catch(undefined),
      state: stateSchema.nullish().catch(undefined),
      _meta: z.looseObject({}).nullish().catch(undefined)
    }),
    _meta: z.looseObject({ isReplay: z.boolean().optional() }).nullish().catch(undefined)
  })
)

export type ParsedAcpSubagentUpdate = {
  outerSessionId: string
  childSessionId: string
  replay: boolean
  label?: string
  state?: NativeChatSubagentState
  error?: string
  tool?: { name: string; callKey: string }
}

const HERMES_IDLE_STATUS: ReadonlyMap<string, NativeChatSubagentState> = new Map([
  ['completed', 'completed'],
  ['failed', 'failed'],
  ['error', 'failed'],
  ['interrupted', 'stopped'],
  ['cancelled', 'stopped'],
  ['stopped', 'stopped'],
  ['timeout', 'unverifiable']
] satisfies [string, NativeChatSubagentState][])

function mapState(
  state: z.infer<typeof stateSchema> | null | undefined,
  hermesStatus: string | undefined
): { state?: NativeChatSubagentState; error?: string } {
  if (!state) {
    return {}
  }
  if (state.state === 'running' || state.state === 'requires_action') {
    return { state: 'working' }
  }
  if (state.state === 'unknown') {
    return { state: 'unverifiable' }
  }
  if (state.state !== 'idle') {
    return {}
  }
  const stopReason = state.stopReason ?? undefined
  if (stopReason === 'end_turn') {
    return { state: 'completed' }
  }
  if (stopReason === 'cancelled') {
    return { state: 'stopped' }
  }
  if (
    stopReason === 'error' ||
    stopReason === 'refusal' ||
    stopReason === 'max_tokens' ||
    stopReason === 'max_turn_requests'
  ) {
    const rawError = state.message?.trim() || (stopReason === 'error' ? undefined : stopReason)
    const error = normalizeChildWorkText(rawError, AGENT_CHILD_WORK_LAST_MESSAGE_MAX_LENGTH)
    return { state: 'failed', ...(error ? { error } : {}) }
  }
  // Hermes PR #137380 emits `idle` without `stopReason` on failure and puts `status` in `_meta.hermes`.
  if (!stopReason && hermesStatus) {
    const mapped = HERMES_IDLE_STATUS.get(hermesStatus)
    if (mapped) {
      const error =
        mapped === 'failed'
          ? normalizeChildWorkText(state.message?.trim(), AGENT_CHILD_WORK_LAST_MESSAGE_MAX_LENGTH)
          : undefined
      return { state: mapped, ...(error ? { error } : {}) }
    }
  }
  return { state: 'idle' }
}

export function parseAcpSubagentUpdate(
  method: string,
  params: unknown
): ParsedAcpSubagentUpdate | null {
  if (
    method !== 'session/update' ||
    typeof params !== 'object' ||
    params === null ||
    !('update' in params) ||
    typeof params.update !== 'object' ||
    params.update === null ||
    !('sessionUpdate' in params.update) ||
    params.update.sessionUpdate !== 'subagent_update'
  ) {
    return null
  }
  const parsed = envelopeSchema.safeParse(params)
  if (!parsed.success) {
    return null
  }
  const { sessionId: outerSessionId, update, _meta } = parsed.data
  const hermes = hermesMetaSchema.safeParse(update._meta).data?.hermes
  const label = update.title?.trim() || update.description?.trim() || undefined
  const mapped = mapState(update.state, hermes?.status)
  const toolName = hermes?.tool?.trim()
  return {
    outerSessionId,
    childSessionId: update.sessionId,
    replay: _meta?.isReplay === true,
    ...(label ? { label } : {}),
    ...(mapped.state ? { state: mapped.state } : {}),
    ...(mapped.error ? { error: mapped.error } : {}),
    ...(toolName
      ? {
          tool: {
            name: toolName,
            callKey:
              hermes?.tool_count !== undefined
                ? `hermes-tool:${hermes.tool_count}:${toolName}`
                : `hermes-tool:${toolName}`
          }
        }
      : {})
  }
}
