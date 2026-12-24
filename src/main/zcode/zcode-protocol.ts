import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { parseZcodeModelOption } from '../../shared/agent-session/options/catalog-providers/agent-session-option-catalog-zcode'
import type { SessionConfigOption } from '../acp/generated/acp-protocol.generated'

export type ZcodeModelRef = { providerId: string; modelId: string }
export type ZcodeEffortChoice = { value: string; label: string }
export type StoredZcodeModel = {
  ref: ZcodeModelRef
  label: string
  providerLabel?: string
  defaultLevel?: string
  levels: readonly ZcodeEffortChoice[]
}

const modelRefSchema = () =>
  z.object({
    providerId: z.string().min(1),
    modelId: z.string().min(1)
  })

const reasoningLevelSchema = () =>
  z.object({
    value: z.string().min(1),
    label: z.string().min(1)
  })

export const ZCODE_SELECTABLE_MODES = [
  { value: 'build', name: 'Ask' },
  { value: 'edit', name: 'Accept edits' },
  { value: 'yolo', name: 'Full access' }
] as const

export const ZCODE_SELECTABLE_MODE_SET = new Set<string>(
  ZCODE_SELECTABLE_MODES.map((entry) => entry.value)
)

export const zcodeModelId = (ref: ZcodeModelRef): string => `${ref.providerId}/${ref.modelId}`

export const zcodeSessionSchema = lazyZodSchema(() =>
  z.object({
    session: z.object({ sessionId: z.string().min(1) })
  })
)

export const zcodeAddressSchema = lazyZodSchema(() => z.object({ sessionId: z.string().min(1) }))

export const zcodeSetConfigOptionSchema = lazyZodSchema(() =>
  z.object({
    configId: z.string().min(1),
    value: z.string()
  })
)

export const zcodePromptSchema = lazyZodSchema(() =>
  z.object({
    prompt: z.array(z.object({ type: z.literal('text'), text: z.string() })).min(1)
  })
)

export const zcodeSendReplySchema = lazyZodSchema(() =>
  z.object({
    accepted: z.literal(true),
    turnId: z.string().min(1).optional(),
    stateRevision: z.number().optional()
  })
)

export const zcodeStateUpdatedSchema = lazyZodSchema(() =>
  z.object({
    sessionId: z.string(),
    scope: z.string().optional(),
    reason: z.string().optional(),
    revision: z.number().optional(),
    patch: z.object({ status: z.string().optional() }).optional()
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
          current: ref
            .extend({
              options: z.object({ reasoningLevel: z.string().min(1).optional() }).optional()
            })
            .optional(),
          available: z.array(
            z.object({
              ref,
              label: z.string(),
              providerLabel: z.string().optional(),
              disabledReason: z.string().nullish(),
              reasoning: z
                .object({
                  defaultLevel: z.string().min(1).optional(),
                  levels: z.array(reasoningLevelSchema()).optional()
                })
                .nullish()
            })
          )
        }),
        mode: z.object({ current: z.string().min(1).optional() }).optional(),
        thoughtLevel: z.object({ current: z.string().min(1).optional() }).optional()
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

export function buildZcodeConfigOptions(state: {
  models: ReadonlyMap<string, StoredZcodeModel>
  currentModelId?: string
  currentThoughtLevel?: string
  currentMode: string
}): SessionConfigOption[] {
  const options: SessionConfigOption[] = []
  if (state.currentModelId) {
    options.push({
      id: 'model',
      name: 'Model',
      category: 'model',
      type: 'select',
      currentValue: state.currentModelId,
      options: Array.from(state.models.entries()).map(([value, entry]) => ({
        value,
        name: entry.label,
        ...(entry.providerLabel ? { description: entry.providerLabel } : {})
      }))
    })
  }
  const modeOptions: { value: string; name: string }[] = [...ZCODE_SELECTABLE_MODES]
  if (state.currentMode && !ZCODE_SELECTABLE_MODE_SET.has(state.currentMode)) {
    modeOptions.push({ value: state.currentMode, name: state.currentMode })
  }
  options.push({
    id: 'mode',
    name: 'Mode',
    category: 'mode',
    type: 'select',
    currentValue: state.currentMode,
    options: modeOptions
  })
  const activeModel = state.currentModelId ? state.models.get(state.currentModelId) : undefined
  if (activeModel && activeModel.levels.length > 0) {
    const level =
      state.currentThoughtLevel &&
      activeModel.levels.some((entry) => entry.value === state.currentThoughtLevel)
        ? state.currentThoughtLevel
        : (activeModel.defaultLevel ?? activeModel.levels[0]!.value)
    options.push({
      id: 'thought_level',
      name: 'Reasoning effort',
      category: 'thought_level',
      type: 'select',
      currentValue: level,
      options: activeModel.levels.map((entry) => ({ value: entry.value, name: entry.label }))
    })
  }
  return options
}

export function parseZcodeSubscribeSnapshot(subscription: unknown): {
  models: Map<string, StoredZcodeModel>
  currentModelId: string
  currentThoughtLevel?: string
  currentMode: string
  availableModels: { modelId: string; name: string; description?: string }[]
} {
  const {
    snapshot: { settings }
  } = zcodeSnapshotSchema.parse(subscription)
  const models = new Map<string, StoredZcodeModel>()
  for (const row of settings.model.available) {
    const id = zcodeModelId(row.ref)
    if (row.disabledReason || !parseZcodeModelOption(id)) {
      continue
    }
    models.set(id, {
      ref: row.ref,
      label: row.label,
      providerLabel: row.providerLabel,
      defaultLevel: row.reasoning?.defaultLevel,
      levels: row.reasoning?.levels ?? []
    })
  }
  const currentId = settings.model.current ? zcodeModelId(settings.model.current) : undefined
  if (!currentId || !models.has(currentId)) {
    throw new Error('ZCode has no model configured')
  }
  return {
    models,
    currentModelId: currentId,
    currentThoughtLevel:
      settings.model.current?.options?.reasoningLevel ??
      settings.thoughtLevel?.current ??
      models.get(currentId)?.defaultLevel,
    // Report 'unknown' when ZCode omits mode so Orca's handshake enforces the selected mode.
    currentMode: settings.mode?.current ?? 'unknown',
    availableModels: Array.from(models.entries()).map(([modelId, row]) => ({
      modelId,
      name: row.label,
      description: row.providerLabel
    }))
  }
}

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
