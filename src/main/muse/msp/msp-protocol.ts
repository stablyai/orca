// Wire types and tolerant Zod parsers for Muse Session Protocol (MSP).

import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { isMspRecord } from './msp-protocol-errors'

export {
  MSP_ERROR_CODES,
  MspConnectionClosedError,
  MspRpcError,
  MspTimeoutError,
  isMspAuthError,
  isMspRecord,
  mintMspCommandId,
  mspErrorDataRecord
} from './msp-protocol-errors'

export type MspApprovalMode = 'allowAll' | 'promptUnmatched' | 'onRequest' | 'denyUnmatched'

export type MspReasoningEffort =
  | 'none'
  | 'minimal'
  | 'low'
  | 'medium'
  | 'high'
  | 'xhigh'
  | 'max'
  | 'ultra'

export type MspSessionMcpServerConfig =
  | {
      transport: 'stdio'
      command: string
      args?: string[]
      env?: Record<string, string>
      mode?: 'required' | 'optional'
    }
  | {
      transport: 'streamableHttp'
      url: string
      headers?: Record<string, string>
      mode?: 'required' | 'optional'
    }

export type MspSessionConfig = {
  developerPrompt?: string | null
  mcpServers?: Record<string, MspSessionMcpServerConfig>
}

export type MspTurnInputPart =
  | { type: 'text'; text: string }
  | { type: 'image'; mediaType: string; base64Data: string; width?: number; height?: number }
  | { type: 'skill'; selector: string; arguments?: string; source?: string }

export const mspRpcEnvelopeSchema = lazyZodSchema(() =>
  z.looseObject({
    jsonrpc: z.literal('2.0').optional(),
    id: z.union([z.string(), z.number(), z.null()]).optional(),
    method: z.string().optional(),
    params: z.unknown().optional(),
    result: z.unknown().optional(),
    error: z
      .looseObject({
        code: z.number(),
        message: z.string(),
        data: z.unknown().optional()
      })
      .optional()
  })
)

export const mspInitializeResultSchema = lazyZodSchema(() =>
  z.looseObject({
    serverInfo: z.looseObject({ name: z.string(), version: z.string() }).optional(),
    userAgent: z.string().optional(),
    museHome: z.string().optional(),
    grantedCapabilities: z.array(z.string()).default([]),
    experimentalApi: z.boolean().default(false),
    sessionDurability: z.string().optional(),
    schema: z
      .looseObject({
        version: z.number().optional(),
        fingerprint: z.string().optional(),
        compatibilityEpoch: z.number().optional()
      })
      .optional()
  })
)
export type MspInitializeResult = z.infer<typeof mspInitializeResultSchema>

export const mspModelEffortVariantSchema = lazyZodSchema(() =>
  z
    .looseObject({
      effort: z.string().optional(),
      tier: z.string().optional(),
      description: z.string().nullish()
    })
    .refine((variant) => typeof variant.effort === 'string' || typeof variant.tier === 'string', {
      message: 'Expected effort or tier'
    })
    .transform((variant) => {
      const { tier, effort, ...rest } = variant
      return {
        ...rest,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: refine() above guarantees tier is a string whenever effort is absent.
        effort: effort ?? (tier as string),
        ...(variant.description !== undefined ? { description: variant.description } : {})
      }
    })
)

export const mspModelCatalogEntrySchema = lazyZodSchema(() =>
  z.looseObject({
    modelId: z.string(),
    displayLabel: z.string(),
    providerId: z.string().optional(),
    profileId: z.string().nullish(),
    description: z.string().nullish(),
    contextLimit: z.number().int().positive().nullish(),
    outputLimit: z.number().int().positive().nullish(),
    isActive: z.boolean().optional(),
    isDefault: z.boolean().optional(),
    defaultReasoningEffort: z.string().nullish(),
    variants: z.array(z.string()).nullish(),
    // Falls back to `variants`, so one odd entry does not hide every model.
    reasoningEffortVariants: z.array(mspModelEffortVariantSchema).nullish().catch(undefined)
  })
)
export type MspModelCatalogEntry = z.infer<typeof mspModelCatalogEntrySchema>

export const mspModelListResultSchema = lazyZodSchema(() =>
  z.looseObject({
    models: z.array(mspModelCatalogEntrySchema).default([])
  })
)

export const mspSessionSchema = lazyZodSchema(() =>
  z.looseObject({
    sessionId: z.string(),
    activeTurnId: z.string().nullish(),
    name: z.string().nullish(),
    generatedName: z.string().nullish(),
    model: z
      .looseObject({
        modelId: z.string(),
        providerId: z.string().optional(),
        profileId: z.string().nullish(),
        displayLabel: z.string().optional()
      })
      .nullish(),
    modelId: z.string().nullish(),
    reasoningEffort: z.string().nullish(),
    approvalMode: z.unknown().nullish(),
    goal: z.unknown().nullish(),
    contextUsage: z.unknown().nullish()
  })
)
export type MspSessionSnapshot = z.infer<typeof mspSessionSchema>

export const mspPendingRequestPointerSchema = lazyZodSchema(() =>
  z.looseObject({
    kind: z.string(),
    approvalId: z.string().optional(),
    userInputId: z.string().optional(),
    viewCursor: z.string()
  })
)

export const mspSessionStartResultSchema = lazyZodSchema(() =>
  z.looseObject({
    session: mspSessionSchema,
    viewCursor: z.string()
  })
)

export const mspSessionResumeResultSchema = lazyZodSchema(() =>
  z.looseObject({
    session: mspSessionSchema,
    viewCursor: z.string(),
    pendingRequests: z.array(mspPendingRequestPointerSchema).default([]),
    history: z
      .looseObject({
        mode: z.string().optional(),
        items: z.array(z.unknown()).optional(),
        events: z.array(z.unknown()).optional()
      })
      .optional()
  })
)

export const mspTurnStartResultSchema = lazyZodSchema(() =>
  z.looseObject({
    commandId: z.string(),
    status: z.string(),
    disposition: z.enum(['started', 'queued', 'steered']).or(z.string()),
    turnId: z.string(),
    startedNewTurn: z.boolean().optional()
  })
)

export const mspTurnSteerResultSchema = lazyZodSchema(() =>
  z.looseObject({
    commandId: z.string(),
    status: z.string(),
    turnId: z.string()
  })
)

export const mspApprovalRequirementRefSchema = lazyZodSchema(() =>
  z.looseObject({
    approvalId: z.string(),
    sourceIndex: z.number().int()
  })
)
export type MspApprovalRequirementRef = z.infer<typeof mspApprovalRequirementRefSchema>

export const mspApprovalChoiceSchema = lazyZodSchema(() =>
  z.looseObject({
    choiceId: z.string(),
    decision: z.string(),
    label: z.string(),
    scope: z.string(),
    rulePreview: z.string().optional(),
    acceptsFeedback: z.boolean().optional()
  })
)
export type MspApprovalChoice = z.infer<typeof mspApprovalChoiceSchema>

export const mspApprovalStageSchema = lazyZodSchema(() =>
  z.looseObject({
    index: z.number().int().optional(),
    command: z.string().optional(),
    argv: z.array(z.string()).optional(),
    summary: z.string().optional(),
    status: z.string().optional()
  })
)

export const mspApprovalSubjectSchema = lazyZodSchema(() =>
  z.looseObject({
    kind: z.string(),
    command: z.string().optional(),
    argv: z.array(z.string()).optional(),
    stages: z.array(mspApprovalStageSchema).optional(),
    toolName: z.string().optional(),
    path: z.string().optional(),
    paths: z.array(z.string()).optional(),
    workspaceRoot: z.string().optional(),
    host: z.string().optional(),
    port: z.number().int().optional(),
    protocol: z.string().optional(),
    target: z.string().optional(),
    description: z.string().optional(),
    summary: z.string().optional()
  })
)
export type MspApprovalSubject = z.infer<typeof mspApprovalSubjectSchema>

export const mspApprovalSubagentOriginSchema = lazyZodSchema(() =>
  z.looseObject({
    subagentId: z.string(),
    childSessionId: z.string(),
    childRunId: z.string()
  })
)

export const mspApprovalRequestSchema = lazyZodSchema(() =>
  z.looseObject({
    sessionId: z.string().optional(),
    approvalId: z.string(),
    turnId: z.string().optional(),
    itemId: z.string().optional(),
    toolCallId: z.string().optional(),
    currentRequirementId: mspApprovalRequirementRefSchema,
    availableChoices: z.array(mspApprovalChoiceSchema),
    subject: mspApprovalSubjectSchema.optional(),
    protectedWrite: z.boolean().optional(),
    judgeEscalated: z.boolean().optional(),
    subagentOrigin: mspApprovalSubagentOriginSchema.optional(),
    title: z.string().optional(),
    reason: z.string().optional()
  })
)
export type MspApprovalRequest = z.infer<typeof mspApprovalRequestSchema>

export const mspUserInputOptionSchema = lazyZodSchema(() =>
  z.looseObject({
    label: z.string(),
    description: z.string().optional(),
    preview: z
      .union([
        z.string(),
        z.looseObject({
          text: z.string().optional(),
          content: z.string().optional(),
          markdown: z.string().optional()
        })
      ])
      .optional()
  })
)

export const mspUserInputQuestionSchema = lazyZodSchema(() =>
  z.looseObject({
    id: z.string(),
    header: z.string().optional(),
    question: z.string(),
    selection: z
      .looseObject({
        mode: z.enum(['single', 'multiple']).or(z.string()),
        minSelections: z.number().int().positive().optional(),
        maxSelections: z.number().int().positive().optional()
      })
      .optional(),
    options: z.array(mspUserInputOptionSchema).default([])
  })
)
export type MspUserInputQuestion = z.infer<typeof mspUserInputQuestionSchema>

export const mspUserInputRequestSchema = lazyZodSchema(() =>
  z.looseObject({
    sessionId: z.string().optional(),
    userInputId: z.string(),
    turnId: z.string().optional(),
    itemId: z.string().optional(),
    toolCallId: z.string().optional(),
    toolName: z.string().optional(),
    questions: z.array(mspUserInputQuestionSchema),
    autoResolutionMs: z.number().int().positive().optional()
  })
)
export type MspUserInputRequest = z.infer<typeof mspUserInputRequestSchema>

export const mspTokenUsageSchema = lazyZodSchema(() =>
  z.looseObject({
    inputTokens: z.number().int().nonnegative().optional(),
    outputTokens: z.number().int().nonnegative().optional(),
    cachedTokens: z.number().int().nonnegative().optional(),
    cacheReadTokens: z.number().int().nonnegative().optional(),
    cacheWriteTokens: z.number().int().nonnegative().optional(),
    reasoningTokens: z.number().int().nonnegative().optional()
  })
)
export type MspTokenUsage = z.infer<typeof mspTokenUsageSchema>

export const mspWorkflowChildSchema = lazyZodSchema(() =>
  z.looseObject({
    childId: z.string(),
    attempt: z.number().int().nonnegative(),
    label: z.string().optional(),
    phase: z.string().optional(),
    modelId: z.string().optional(),
    status: z.string().optional(),
    terminal: z.string().optional(),
    durationMs: z.number().int().nonnegative().optional(),
    totalTokens: z.number().int().nonnegative().optional(),
    failureKind: z.string().optional(),
    failureReason: z.string().optional()
  })
)
export type MspWorkflowChild = z.infer<typeof mspWorkflowChildSchema>

export const mspItemSchema = lazyZodSchema(() =>
  z.looseObject({
    itemId: z.string(),
    kind: z.string(),
    turnId: z.string().nullish(),
    revision: z.number().int().optional(),
    status: z.string().optional(),
    recordedAt: z.string().optional(),
    fallbackText: z.string().optional(),
    text: z.string().optional(),
    displayText: z.string().optional(),
    commandId: z.string().optional(),
    summary: z.array(z.string()).optional(),
    cutOff: z.boolean().optional(),
    tool: z.string().optional(),
    callId: z.string().optional(),
    args: z.string().optional(),
    bashTitle: z.string().optional(),
    visibleOutput: z.string().optional(),
    truncated: z.boolean().optional(),
    background: z.boolean().optional(),
    workId: z.string().optional(),
    patchRef: z.looseObject({ id: z.string() }).optional(),
    patchSummary: z
      .looseObject({
        files: z.number().int().optional(),
        added: z.number().int().optional(),
        removed: z.number().int().optional()
      })
      .optional(),
    outputRef: z.looseObject({ id: z.string(), byteLen: z.number().int().optional() }).optional(),
    subagentId: z.string().optional(),
    childSessionId: z.string().optional(),
    parentSubagentId: z.string().optional(),
    agentPath: z.string().optional(),
    depth: z.number().int().optional(),
    role: z.string().optional(),
    objective: z.string().optional(),
    controlStatus: z.string().optional(),
    usage: mspTokenUsageSchema.optional(),
    result: z
      .looseObject({
        summary: z.string().optional(),
        text: z.string().optional(),
        drained: z.boolean().optional(),
        superseded: z.boolean().optional()
      })
      .optional(),
    workflowRunId: z.string().optional(),
    declaredPhase: z.string().optional(),
    scriptId: z.string().optional(),
    entryId: z.string().optional(),
    finalSummary: z.string().optional(),
    message: z.string().optional(),
    stopAvailable: z.boolean().optional(),
    children: z.array(mspWorkflowChildSchema).optional(),
    taskId: z.string().optional(),
    commandText: z.string().optional(),
    tokensBefore: z.number().int().optional(),
    tokensAfter: z.number().int().optional(),
    trigger: z.string().optional(),
    monitorId: z.string().optional(),
    monitorDescription: z.string().optional(),
    backgroundTerminalCompletion: z.looseObject({}).optional()
  })
)
export type MspItem = z.infer<typeof mspItemSchema>

export const mspTurnCompletedSchema = lazyZodSchema(() =>
  z.looseObject({
    sessionId: z.string(),
    turnId: z.string(),
    terminal: z.string(),
    finishReason: z.string().optional(),
    reason: z.string().nullish(),
    durationMs: z.number().int().nonnegative().optional(),
    error: z
      .looseObject({
        kind: z.string(),
        message: z.string(),
        retryable: z.boolean().optional(),
        requestDenied: z.boolean().optional(),
        quota: z
          .looseObject({
            resetsAtMs: z.number().int().optional(),
            window: z.string().optional(),
            scope: z.string().optional(),
            usedPercent: z.number().optional()
          })
          .nullish()
      })
      .nullish()
  })
)
export type MspTurnCompleted = z.infer<typeof mspTurnCompletedSchema>

export const mspGoalSchema = lazyZodSchema(() =>
  z.looseObject({
    objective: z.string(),
    status: z.string(),
    percentComplete: z.number().optional(),
    currentWork: z.string().optional(),
    nextWork: z.string().optional(),
    createdAtMs: z.number().int().optional(),
    updatedAtMs: z.number().int().optional()
  })
)

export function mspSessionEffectiveModelId(session: MspSessionSnapshot): string | undefined {
  return session.model?.modelId ?? session.modelId ?? undefined
}

function extractMspApprovalModeRaw(raw: unknown): string | undefined {
  if (typeof raw === 'string') {
    return raw
  }
  if (!isMspRecord(raw)) {
    return undefined
  }
  if (raw.effectiveMode !== undefined && raw.effectiveMode !== null) {
    if (typeof raw.effectiveMode === 'string') {
      return raw.effectiveMode
    }
    if (isMspRecord(raw.effectiveMode)) {
      const inner =
        raw.effectiveMode.effectiveMode !== undefined && raw.effectiveMode.effectiveMode !== null
          ? raw.effectiveMode.effectiveMode
          : raw.effectiveMode.mode
      return typeof inner === 'string' ? inner : undefined
    }
    return undefined
  }
  return typeof raw.mode === 'string' ? raw.mode : undefined
}

export function parseMspApprovalMode(raw: unknown): MspApprovalMode | undefined {
  const mode = extractMspApprovalModeRaw(raw)
  if (
    mode === 'allowAll' ||
    mode === 'promptUnmatched' ||
    mode === 'onRequest' ||
    mode === 'denyUnmatched'
  ) {
    return mode
  }
  return undefined
}

export function mspSessionEffectiveApprovalMode(
  session: MspSessionSnapshot
): MspApprovalMode | undefined {
  return parseMspApprovalMode(session.approvalMode)
}
