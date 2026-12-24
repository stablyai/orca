import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { mapZcodeToolUpdate } from './zcode-protocol'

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
