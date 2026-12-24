import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'

export type ZcodeModelRef = { providerId: string; modelId: string }

const modelRefSchema = () =>
  z.object({
    providerId: z.string().min(1),
    modelId: z.string().min(1)
  })

export const zcodeModelId = (ref: ZcodeModelRef): string => `${ref.providerId}/${ref.modelId}`

export const zcodeSessionSchema = lazyZodSchema(() =>
  z.object({
    session: z.object({ sessionId: z.string().min(1) })
  })
)

export const zcodeAddressSchema = lazyZodSchema(() => z.object({ sessionId: z.string().min(1) }))

export const zcodePromptSchema = lazyZodSchema(() =>
  z.object({
    prompt: z.array(z.object({ type: z.literal('text'), text: z.string() })).min(1)
  })
)

export const zcodeSendReplySchema = lazyZodSchema(() =>
  z.object({
    accepted: z.literal(true),
    turnId: z.string().min(1).optional()
  })
)

export const zcodePermissionRequestSchema = lazyZodSchema(() =>
  z.object({
    sessionId: z.string(),
    toolName: z.string(),
    input: z.unknown(),
    requestId: z.string().optional(),
    toolCallId: z.string().optional()
  })
)

export const zcodePermissionAnswerSchema = lazyZodSchema(() =>
  z.object({
    outcome: z.object({ outcome: z.literal('selected'), optionId: z.literal('allow') })
  })
)

export const zcodeSessionEventSchema = lazyZodSchema(() =>
  z.object({
    sessionId: z.string(),
    turnId: z.string().optional(),
    type: z.string(),
    payload: z.unknown()
  })
)

export const zcodeTextDeltaSchema = lazyZodSchema(() =>
  z.object({
    kind: z.literal('text_delta'),
    delta: z.string()
  })
)

export const zcodeTurnCompletedSchema = lazyZodSchema(() =>
  z.object({
    resultType: z.string().optional(),
    response: z.string().optional()
  })
)

export const zcodeTurnFailedSchema = lazyZodSchema(() =>
  z.object({
    error: z.object({ message: z.string(), detail: z.string().optional() })
  })
)

export const zcodeSnapshotSchema = lazyZodSchema(() => {
  const ref = modelRefSchema()
  return z.object({
    snapshot: z.object({
      settings: z.object({
        model: z.object({
          current: ref.optional(),
          available: z.array(
            z.object({
              ref,
              label: z.string(),
              providerLabel: z.string().optional(),
              disabledReason: z.string().nullish(),
              reasoning: z.object({ defaultLevel: z.string().optional() }).nullish()
            })
          )
        }),
        mode: z.object({ current: z.string().optional() }).optional()
      })
    })
  })
})

const zcodeToolUpdatedSchema = lazyZodSchema(() =>
  z.discriminatedUnion('kind', [
    z.object({
      kind: z.literal('scheduled'),
      toolCallId: z.string().min(1),
      toolName: z.string().min(1),
      input: z.unknown().optional()
    }),
    z.object({ kind: z.literal('started'), toolCallId: z.string().min(1) }),
    z.object({
      kind: z.literal('result'),
      toolCallId: z.string().min(1),
      result: z.unknown().optional()
    }),
    z.object({
      kind: z.literal('error'),
      toolCallId: z.string().min(1),
      error: z.unknown().optional()
    })
  ])
)

export function mapZcodeToolUpdate(payload: unknown): Record<string, unknown> | null {
  const tool = zcodeToolUpdatedSchema.safeParse(payload).data
  if (!tool) {
    return null
  }
  if (tool.kind === 'scheduled') {
    return {
      sessionUpdate: 'tool_call',
      toolCallId: tool.toolCallId,
      title: tool.toolName,
      status: 'pending',
      rawInput: tool.input
    }
  }
  if (tool.kind === 'started') {
    return { sessionUpdate: 'tool_call_update', toolCallId: tool.toolCallId, status: 'in_progress' }
  }
  if (tool.kind === 'result') {
    return {
      sessionUpdate: 'tool_call_update',
      toolCallId: tool.toolCallId,
      status: 'completed',
      rawOutput: tool.result
    }
  }
  return {
    sessionUpdate: 'tool_call_update',
    toolCallId: tool.toolCallId,
    status: 'failed',
    rawOutput: tool.error
  }
}
