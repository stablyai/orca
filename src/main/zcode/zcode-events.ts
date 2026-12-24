import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import type { AcpJsonRpcPeer } from '../acp/transport/acp-json-rpc-peer'
import {
  mapZcodeToolUpdate,
  zcodePermissionAnswerSchema,
  zcodePermissionRequestSchema,
  zcodeStateUpdatedSchema
} from './zcode-protocol'

const ZCODE_PROMPT_END_REASONS = new Set([
  'prompt_failed',
  'prompt_completed',
  'prompt_cancelled',
  'prompt_stopped'
])

const sessionEventSchema = lazyZodSchema(() =>
  z.object({
    sessionId: z.string(),
    turnId: z.string().optional(),
    type: z.string(),
    payload: z.unknown()
  })
)

const textDeltaSchema = lazyZodSchema(() =>
  z.object({
    kind: z.literal('text_delta'),
    delta: z.string()
  })
)

const turnCompletedSchema = lazyZodSchema(() =>
  z.object({
    resultType: z.string().optional(),
    response: z.string().optional()
  })
)

const turnFailedSchema = lazyZodSchema(() =>
  z.object({
    error: z.object({ message: z.string(), detail: z.string().optional() })
  })
)

export type ActiveZcodeTurn = {
  turnId?: string
  accepted: boolean
  stateRevision?: number
  cancelling: boolean
  emittedText: boolean
  resolve: (result: { stopReason: 'end_turn' | 'cancelled' }) => void
  reject: (error: Error) => void
}

export function dispatchZcodeSessionEvent(
  params: unknown,
  state: {
    sessionId?: string
    turn?: ActiveZcodeTurn
    ignoredTurns: Set<string>
    clearTurn: () => void
    emitUpdate: (update: Record<string, unknown>) => void
  }
): void {
  const event = sessionEventSchema.safeParse(params).data
  if (!event || event.sessionId !== state.sessionId) {
    return
  }
  if (event.turnId && state.ignoredTurns.has(event.turnId)) {
    if (event.type === 'turn.completed' || event.type === 'turn.failed') {
      state.ignoredTurns.delete(event.turnId)
    }
    return
  }
  const turn = state.turn
  if (!turn) {
    return
  }
  if (event.type === 'turn.started' && event.turnId && !turn.turnId) {
    turn.turnId = event.turnId
    return
  }
  if (event.turnId && turn.turnId && event.turnId !== turn.turnId) {
    return
  }
  if (turn.cancelling) {
    if (event.type === 'turn.completed' || event.type === 'turn.failed') {
      state.clearTurn()
      turn.resolve({ stopReason: 'cancelled' })
    }
    return
  }
  if (event.type === 'model.streaming') {
    const delta = textDeltaSchema.safeParse(event.payload).data
    if (delta) {
      turn.emittedText = true
      state.emitUpdate({
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: delta.delta }
      })
    }
  } else if (event.type === 'tool.updated') {
    const update = mapZcodeToolUpdate(event.payload)
    if (update) {
      state.emitUpdate(update)
    }
  } else if (event.type === 'turn.completed') {
    state.clearTurn()
    const parsed = turnCompletedSchema.safeParse(event.payload)
    if (!parsed.success) {
      turn.reject(new Error('ZCode returned a malformed turn completion'))
    } else if (parsed.data.resultType === 'cancelled') {
      turn.resolve({ stopReason: 'cancelled' })
    } else if (parsed.data.resultType && parsed.data.resultType !== 'success') {
      turn.reject(new Error(`ZCode turn ended with ${parsed.data.resultType}`))
    } else {
      if (!turn.emittedText && parsed.data.response) {
        state.emitUpdate({
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: parsed.data.response }
        })
      }
      turn.resolve({ stopReason: 'end_turn' })
    }
  } else if (event.type === 'turn.failed') {
    state.clearTurn()
    const failed = turnFailedSchema.safeParse(event.payload).data
    turn.reject(new Error(failed?.error.detail || failed?.error.message || 'ZCode turn failed'))
  }
}

export function dispatchZcodeStateUpdated(
  params: unknown,
  state: {
    sessionId?: string
    turn?: ActiveZcodeTurn
    ignoredTurns: Set<string>
    clearTurn: () => void
  }
): void {
  const turn = state.turn
  if (!turn) {
    return
  }
  const update = zcodeStateUpdatedSchema.safeParse(params).data
  if (!update || update.sessionId !== state.sessionId || update.scope !== 'session') {
    return
  }
  if (update.reason === 'prompt_started') {
    turn.accepted = true
    if (update.revision !== undefined) {
      turn.stateRevision = update.revision
    }
    return
  }
  if (!turn.cancelling || !turn.accepted) {
    return
  }
  const ended =
    (update.reason !== undefined && ZCODE_PROMPT_END_REASONS.has(update.reason)) ||
    update.patch?.status === 'idle'
  if (!ended) {
    return
  }
  if (
    turn.stateRevision !== undefined &&
    update.revision !== undefined &&
    update.revision <= turn.stateRevision
  ) {
    return
  }
  if (turn.turnId) {
    state.ignoredTurns.add(turn.turnId)
  }
  state.clearTurn()
  turn.resolve({ stopReason: 'cancelled' })
}

export async function forwardZcodePermissionRequest(
  params: unknown,
  state: {
    host: AcpJsonRpcPeer
    sessionId?: string
    getTurn: () => ActiveZcodeTurn | undefined
    signal?: AbortSignal
  }
): Promise<{ decision: 'allow' | 'deny' }> {
  const ask = zcodePermissionRequestSchema.safeParse(params).data
  const toolCallId = ask?.toolCallId ?? ask?.requestId
  const turn = state.getTurn()
  if (
    !ask ||
    !toolCallId ||
    ask.sessionId !== state.sessionId ||
    !turn ||
    turn.cancelling ||
    state.signal?.aborted
  ) {
    return { decision: 'deny' }
  }
  let hostRequestId: number | undefined
  let onAbort: (() => void) | undefined
  try {
    const request = state.host.request(
      'session/request_permission',
      {
        sessionId: state.sessionId,
        toolCall: { toolCallId, title: ask.toolName, rawInput: ask.input },
        options: [
          { optionId: 'allow', name: 'Allow once', kind: 'allow_once' },
          { optionId: 'deny', name: 'Deny', kind: 'reject_once' }
        ]
      },
      { onId: (id) => (hostRequestId = id) }
    )
    void request.catch(() => {})
    const answer = state.signal
      ? await Promise.race([
          request,
          new Promise<never>((_, reject) => {
            onAbort = () => {
              if (hostRequestId !== undefined) {
                void state.host
                  .notify('$/cancel_request', { requestId: hostRequestId })
                  .catch(() => {})
              }
              reject(new Error('Permission request cancelled'))
            }
            state.signal!.addEventListener('abort', onAbort, { once: true })
          })
        ])
      : await request
    const allowed = zcodePermissionAnswerSchema.safeParse(answer).success
    return {
      decision:
        allowed && !state.signal?.aborted && turn === state.getTurn() && !turn.cancelling
          ? 'allow'
          : 'deny'
    }
  } catch {
    return { decision: 'deny' }
  } finally {
    if (state.signal && onAbort) {
      state.signal.removeEventListener('abort', onAbort)
    }
  }
}
