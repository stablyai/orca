import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { acpNotificationEnvelopeSchema } from '../protocol/acp-session-events'
import type { AcpDialect, AcpDialectNotification, AcpHookBlock } from './acp-dialect'
import type { AvailableCommand, ToolCallUpdate } from '../generated/acp-protocol.generated'
import { acpErrorDataWords, type AcpAgentError } from '../transport/acp-errors'
import {
  grokBillingReset,
  isGrokBalanceExhausted,
  isGrokFreeUsageExhausted
} from './grok-usage-limit'
import { grokRequest, grokSettleRequest } from './grok-requests'
import { grokBilledUsed, grokLiveContextUsage, grokResponded } from './grok-context-usage'
import { grokBackgroundTaskNotification, grokToolBackgroundTasks } from './grok-background-tasks'
import { GROK_CONTEXT_WINDOWS } from './grok-context-window'
import { grokModelEfforts } from './grok-model-catalog'
import { grokSubagentNotification, grokToolSubagents } from './grok-subagents'
import { grokSubagentStop } from './grok-subagent-stop'
import { grokThreadGoalReport } from './grok-goal-updates'
import { grokBackgroundTaskStop } from './grok-background-task-stop'

const tokenCount = lazyZodSchema(() => z.number().int().nonnegative())
const toolMetaSchema = lazyZodSchema(() =>
  z.object({ 'x.ai/tool': z.object({ name: z.string().min(1) }) })
)
const turnMetaSchema = lazyZodSchema(() =>
  z.looseObject({
    promptId: z.string().optional(),
    turnStartMs: tokenCount.optional()
  })
)
const completionSchema = lazyZodSchema(() =>
  z.looseObject({
    sessionUpdate: z.literal('turn_completed'),
    prompt_id: z.string(),
    stop_reason: z.string(),
    agent_result: z.string().nullish(),
    elapsed_ms: tokenCount.optional()
  })
)
const retrySchema = lazyZodSchema(() =>
  z.looseObject({
    sessionUpdate: z.literal('retry_state'),
    type: z.string(),
    message: z.string().optional()
  })
)
const promptCompleteSchema = lazyZodSchema(() =>
  z.looseObject({
    sessionId: z.string(),
    promptId: z.string(),
    stopReason: z.string(),
    agentResult: z.string().nullish()
  })
)
const hookDeniedSchema = lazyZodSchema(() =>
  z.looseObject({
    cancellationCategory: z.literal('HookDenied'),
    cancellationContext: z.looseObject({ reason: z.string().optional() }).nullish()
  })
)
// A 429 is also ordinary throttling, so only Grok's own code makes it a used-up allowance.
const rateLimitFailure = (words: string | null | undefined) =>
  isGrokFreeUsageExhausted(words)
    ? { stopReason: 'rate_limit' }
    : { stopReason: 'error', providerFailure: true }
// The notices carry no code, so a spent balance's stop is read from its words.
const noticeFailure = (stopReason: string, words: string | null | undefined) =>
  FAILED_STOP_REASONS.includes(stopReason) && isGrokBalanceExhausted(words)
    ? { stopReason: 'rate_limit', readUsageLimitReset: true as const }
    : stopReason === 'rate_limit'
      ? rateLimitFailure(words)
      : { stopReason }
const promptErrorDataSchema = lazyZodSchema(() => z.looseObject({ message: z.string() }))
const promptErrorDetail = (error: AcpAgentError) =>
  promptErrorDataSchema.safeParse(error.data).data?.message
// Grok's code for an HTTP 429; /compact keeps it when it wraps the error.
const RATE_LIMITED_ERROR_CODE = -32003
const FAILED_STOP_REASONS = ['error', 'rate_limit']
const SESSION_NOTIFICATIONS = ['x.ai/session_notification', 'x.ai/session/update']

function failureDetail(stopReason: string, result: string | null | undefined): string | undefined {
  return FAILED_STOP_REASONS.includes(stopReason) && result?.trim() ? result : undefined
}
const queueSchema = lazyZodSchema(() =>
  z.object({ sessionId: z.string(), runningPromptId: z.string().nullish() })
)
const windowTokens = lazyZodSchema(() => z.number().int().positive().optional().catch(undefined))
const modelsSchema = lazyZodSchema(() =>
  z.object({
    currentModelId: z.string().optional(),
    availableModels: z
      .array(
        z.object({
          modelId: z.string(),
          _meta: z
            .object({ contextWindow: windowTokens, totalContextTokens: windowTokens })
            .nullish()
        })
      )
      .optional()
  })
)

function contextWindow(models: unknown): number | undefined {
  const parsed = modelsSchema.safeParse(models)
  if (!parsed.success) {
    return undefined
  }
  const { currentModelId, availableModels = [] } = parsed.data
  const current = availableModels.find((model) => model.modelId === currentModelId)?._meta
  if (current !== undefined) {
    return current?.contextWindow ?? current?.totalContextTokens
  }
  return availableModels.find((model) => model._meta?.totalContextTokens)?._meta?.totalContextTokens
}

// Grok reports hook denial as cancellation with a verdict in _meta.
function hookBlock(meta: unknown): AcpHookBlock | undefined {
  const parsed = hookDeniedSchema.safeParse(meta)
  const reason = parsed.data?.cancellationContext?.reason?.trim()
  return parsed.success ? (reason ? { reason } : {}) : undefined
}

function completionEnd(
  completion: z.infer<typeof completionSchema>,
  meta: unknown
): NonNullable<Extract<AcpDialectNotification, { disposition: 'map' }>['end']> {
  const detail = failureDetail(completion.stop_reason, completion.agent_result)
  const blocked = hookBlock(meta)
  return {
    ...noticeFailure(completion.stop_reason, completion.agent_result),
    durationMs: completion.elapsed_ms,
    ...(detail ? { failureDetail: detail } : {}),
    ...(blocked ? { hookBlock: blocked } : {})
  }
}

function subagentSessionEnd(method: string, params: unknown): 'completed' | 'stopped' | undefined {
  const canonical = method.startsWith('_') ? method.slice(1) : method
  if (method !== 'session/update' && !SESSION_NOTIFICATIONS.includes(canonical)) {
    return undefined
  }
  const envelope = acpNotificationEnvelopeSchema.safeParse(params)
  const completion = envelope.success ? completionSchema.safeParse(envelope.data.update) : null
  if (!completion?.success) {
    return undefined
  }
  return completion.data.stop_reason === 'cancelled'
    ? 'stopped'
    : completion.data.stop_reason === 'end_turn'
      ? 'completed'
      : undefined
}

function notification(
  method: string,
  params: unknown,
  at: number
): AcpDialectNotification | undefined {
  const canonical = method.startsWith('_') ? method.slice(1) : method
  const backgroundTask = grokBackgroundTaskNotification(canonical, params)
  if (backgroundTask) {
    return backgroundTask
  }
  if (canonical === 'x.ai/models/update') {
    const tokens = contextWindow(params)
    return tokens === undefined
      ? { disposition: 'ignore' }
      : { disposition: 'map', usage: { window: { tokens, capturedAt: at } } }
  }
  if (canonical === 'x.ai/session/prompt_complete') {
    // Duplicate turn endings may supply a missing failure reason.
    const parsed = promptCompleteSchema.safeParse(params)
    const detail = parsed.success
      ? failureDetail(parsed.data.stopReason, parsed.data.agentResult)
      : undefined
    return parsed.success && FAILED_STOP_REASONS.includes(parsed.data.stopReason)
      ? {
          disposition: 'map',
          turn: parsed.data.promptId,
          failure: {
            ...noticeFailure(parsed.data.stopReason, parsed.data.agentResult),
            ...(detail ? { failureDetail: detail } : {})
          }
        }
      : { disposition: 'ignore' }
  }
  if (canonical === 'x.ai/queue/changed') {
    const parsed = queueSchema.safeParse(params)
    return parsed.success && parsed.data.runningPromptId
      ? { disposition: 'map', turn: parsed.data.runningPromptId, started: true }
      : { disposition: 'ignore' }
  }
  if (method !== 'session/update' && !SESSION_NOTIFICATIONS.includes(canonical)) {
    return canonical.startsWith('x.ai/') ? { disposition: 'ignore' } : undefined
  }
  const parsed = acpNotificationEnvelopeSchema.safeParse(params)
  if (!parsed.success) {
    return method === 'session/update' ? undefined : { disposition: 'ignore' }
  }
  const envelope = parsed.data
  const subagent = grokSubagentNotification(envelope.update)
  if (subagent) {
    return {
      disposition: 'map',
      ...(envelope._meta?.isReplay === true ? { replay: true } : {}),
      subagents: [subagent]
    }
  }
  const threadGoal = grokThreadGoalReport(envelope.update)
  if (threadGoal) {
    return {
      disposition: 'map',
      ...(envelope._meta?.isReplay === true ? { replay: true } : {}),
      threadGoal
    }
  }
  const meta = turnMetaSchema.safeParse(envelope._meta)
  const completion = completionSchema.safeParse(envelope.update)
  const responded = grokResponded(envelope.update)
  // Exhausted retries have no turn ID; attach their failure to the running turn.
  const retry = retrySchema.safeParse(envelope.update)
  const retryFailure =
    retry.success && retry.data.type === 'failed' && retry.data.message?.trim()
      ? retry.data.message
      : undefined
  if (method !== 'session/update' && !completion.success && !responded && !retryFailure) {
    return { disposition: 'ignore' }
  }
  const usage = grokLiveContextUsage(envelope._meta, at)
  const billed = responded ? grokBilledUsed(envelope.update, at) : undefined
  const turn = completion.success
    ? completion.data.prompt_id
    : meta.success
      ? meta.data.promptId
      : undefined
  return {
    disposition: 'map',
    ...(turn === undefined ? {} : { turn }),
    ...(meta.success && meta.data.turnStartMs !== undefined ? { at: meta.data.turnStartMs } : {}),
    replay: envelope._meta?.isReplay === true,
    ...(completion.success ? { end: completionEnd(completion.data, envelope._meta) } : {}),
    ...(retryFailure ? { failureDetail: retryFailure } : {}),
    ...(usage ? { usage } : {}),
    ...(responded ? { responded: true } : {}),
    ...(billed ? { billedUsed: billed } : {})
  }
}

// Running chunks report 0; a run with no exit status (spawn error, signal, timeout, backgrounded) reports -1.
const bashResultSchema = lazyZodSchema(() =>
  z.looseObject({ type: z.literal('Bash'), exit_code: z.number().int().nonnegative().safe() })
)

function normalizeToolUpdate(update: ToolCallUpdate): ToolCallUpdate {
  if (update.status !== 'completed' && update.status !== 'failed') {
    return update
  }
  const result = bashResultSchema.safeParse(update.rawOutput)
  return result.success
    ? { ...update, rawOutput: { ...result.data, exitCode: result.data.exit_code } }
    : update
}

const initializeCommandsSchema = lazyZodSchema(() =>
  z.looseObject({
    _meta: z.looseObject({
      grokShell: z.literal(true),
      availableCommands: z.array(z.looseObject({ name: z.string() }))
    })
  })
)
// Initialize lists only built-ins; a skill or workflow that takes a session-gated built-in's name carries these.
const OTHER_ORIGIN_META = ['path', 'scope', 'workflowSource']

const SKILL_SCOPES = new Set<unknown>(['local', 'repo', 'user', 'server', 'bundled', 'plugin'])

function grokBuiltinCommands(initialized: unknown): (command: AvailableCommand) => boolean {
  const parsed = initializeCommandsSchema.safeParse(initialized)
  if (!parsed.success) {
    return () => false
  }
  const names = new Set(parsed.data._meta.availableCommands.map((command) => command.name))
  return (command) =>
    names.has(command.name) && !OTHER_ORIGIN_META.some((key) => command._meta?.[key] !== undefined)
}

export const GROK_ACP_DIALECT: AcpDialect = {
  subagentStop: grokSubagentStop,
  backgroundTaskStop: grokBackgroundTaskStop,
  // Grok queues its own task-completed turn when a background task finishes.
  wakesOnBackgroundExit: true,
  injectedPromptIdentity: true,
  isPlaceholderThought: (update) =>
    update.sessionUpdate === 'agent_thought_chunk' &&
    update.messageId == null &&
    update.content.type === 'text' &&
    update.content.text === '',
  diffNullOldTextIsNewFile: true,
  normalizeToolUpdate,
  toolName: (update) => {
    const parsed = toolMetaSchema.safeParse(update._meta)
    return parsed.success ? parsed.data['x.ai/tool'].name : undefined
  },
  // Grok saves this command and its chained parts, not all of bash; MCP prompts reuse the option id.
  permissionOptionLabel: ({ name }) =>
    name === "Yes, and don't ask again for bash commands"
      ? "Yes, and don't ask again for this command"
      : undefined,
  request: grokRequest,
  elicitationComplete: (method) => method.replace(/^_/, '') === 'x.ai/mcp/elicit_complete',
  settleRequest: grokSettleRequest,
  toolBackgroundTasks: grokToolBackgroundTasks,
  toolSubagents: grokToolSubagents,
  subagentSessionEnd,
  notification,
  textTaskCompletion: (method, params) =>
    method.replace(/^_/, '') === 'x.ai/session/prompt_complete'
      ? promptCompleteSchema.safeParse(params).data
      : undefined,
  contextWindow,
  modelEfforts: grokModelEfforts,
  contextWindows: GROK_CONTEXT_WINDOWS,
  builtinCommands: grokBuiltinCommands,
  // As in Grok's SkillMeta::parse, a skill row has a SkillScope scope and a SKILL.md path; others (e.g. workflow) stay commands.
  skillDescription: ({ description, _meta }) =>
    SKILL_SCOPES.has(_meta?.scope) && typeof _meta?.path === 'string' ? description : null,
  hookBlock,
  promptUsage: grokLiveContextUsage,
  usageAwaitsResponse: true,
  compactionUsageIsStale: true,
  promptErrorDetail,
  promptFailure: (error) =>
    error.code === RATE_LIMITED_ERROR_CODE
      ? rateLimitFailure(promptErrorDetail(error) ?? acpErrorDataWords(error.data))
      : isGrokBalanceExhausted(promptErrorDetail(error) ?? error.message, error.data)
        ? { stopReason: 'rate_limit', readUsageLimitReset: true }
        : undefined,
  usageLimitReset: { method: '_x.ai/billing', read: grokBillingReset },
  failedTurnText: () => 'Grok ended this turn with an error.'
}
