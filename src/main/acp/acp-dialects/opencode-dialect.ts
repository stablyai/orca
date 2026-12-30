import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { usageLimitResetsAt } from '../../../shared/agent-session/failures/agent-session-usage-limit'
import {
  readProviderRetry,
  type AgentSessionProviderRetry
} from '../../../shared/agent-session/failures/agent-session-failure'
import { AcpAgentError } from '../transport/acp-errors'
import type {
  CompactionUpdate,
  SessionUpdate,
  ToolCallUpdate
} from '../generated/acp-protocol.generated'
import type { StructuredAgentListedSelection } from '../../native-chat/agent-session-wire/providers/structured-agent-definition'
import type { AcpDialect } from './acp-dialect'
import { ACP_EXTENSION_SESSION_STEERING } from './acp-steering-dialect'
import {
  opencodeToolBackgroundTasks,
  opencodeToolReceiptRunning
} from './opencode-background-shells'
import { OPENCODE_CHILD_SESSION_CAPABILITY, openCodeChildUpdate } from './opencode-child-sessions'
import { openCodeGoalNotification } from './opencode-goal-updates'
import { isProviderBillingRefusal } from './provider-billing-refusal'

// Normalize rawOutput.metadata to the shared stdout/exitCode fields.
const commandRawOutputSchema = lazyZodSchema(() =>
  z.looseObject({
    output: z.unknown().optional(),
    metadata: z
      .looseObject({
        exit: z.number().int().nullable().optional(),
        output: z.string().optional()
      })
      .optional()
  })
)

const promptFailureDataSchema = lazyZodSchema(() =>
  z.object({
    errorName: z.enum(['provider.quota', 'provider.rate-limit']),
    status: z.number().optional().catch(undefined),
    resetsAt: z.number().optional().catch(undefined),
    retryAfterMs: z.number().nonnegative().optional().catch(undefined)
  })
)

// OpenCode names a failed model-provider call with these; its local refusals use other names.
const providerErrorDataSchema = lazyZodSchema(() =>
  z.looseObject({
    service: z.literal('session'),
    errorName: z.enum([
      'APIError',
      'provider.error',
      'provider.rate-limit',
      'provider.quota',
      'provider.chatgpt-limit',
      'provider.free-limit',
      'provider.budget-limit',
      'provider.model-budget-limit',
      'provider.go-limit',
      'provider.transport',
      'provider.internal',
      'provider.invalid-output',
      'provider.invalid-request',
      'provider.unknown',
      'provider.timeout'
    ])
  })
)

function promptFailure(error: AcpAgentError, at: number) {
  const parsed = promptFailureDataSchema.safeParse(error.data)
  if (!parsed.success || parsed.data.status === 402 || isProviderBillingRefusal(error.message)) {
    // Billing refusals and other provider errors have no reset, but stay the provider's.
    return providerErrorDataSchema.safeParse(error.data).success
      ? { stopReason: 'error', providerFailure: true }
      : undefined
  }
  const { resetsAt, retryAfterMs } = parsed.data
  const reset = usageLimitResetsAt(
    resetsAt ?? (retryAfterMs === undefined ? undefined : at + retryAfterMs),
    at
  )
  return {
    stopReason: 'rate_limit',
    ...(reset === undefined ? {} : { usageLimit: { resetsAt: reset } })
  }
}

// OpenCode 2.x refuses an unknown model write with -32602 and `{ modelId, providerId? }`.
const invalidModelDataSchema = lazyZodSchema(() => z.looseObject({ modelId: z.string().min(1) }))

function unknownModelOption(error: AcpAgentError): boolean {
  return error.code === -32602 && invalidModelDataSchema.safeParse(error.data).success
}

// OpenCode 2.x refuses a session/load outside the session's folder with exactly this data.
const otherFolderRefusalSchema = lazyZodSchema(() =>
  z.strictObject({ sessionId: z.string(), cwd: z.string(), directory: z.string().optional() })
)

function sessionInOtherFolder(error: AcpAgentError, sessionId: string, cwd: string): boolean {
  const data = otherFolderRefusalSchema.safeParse(error.data)
  return (
    error.code === -32602 &&
    data.success &&
    data.data.sessionId === sessionId &&
    data.data.cwd === cwd
  )
}

function normalizeToolUpdate(update: ToolCallUpdate): ToolCallUpdate {
  const parsed = commandRawOutputSchema.safeParse(update.rawOutput)
  if (!parsed.success) {
    return update
  }
  const rawOutput = parsed.data
  const output =
    typeof rawOutput.output === 'string' ? rawOutput.output : rawOutput.metadata?.output
  const hasSharedOutput = ['stdout', 'stderr', 'output_for_prompt'].some(
    (key) => rawOutput[key] !== undefined
  )
  const hasSharedExitCode = rawOutput.exitCode !== undefined || rawOutput.exit_code !== undefined
  const exitCode = rawOutput.metadata?.exit ?? undefined
  if ((output === undefined || hasSharedOutput) && (exitCode === undefined || hasSharedExitCode)) {
    return update
  }
  return {
    ...update,
    rawOutput: {
      ...rawOutput,
      ...(output === undefined || hasSharedOutput ? {} : { stdout: output }),
      ...(exitCode === undefined || hasSharedExitCode ? {} : { exitCode })
    }
  }
}

// Without the client's `session.compaction` capability, OpenCode reports compaction in this marker.
const compactionMarkerSchema = lazyZodSchema(() =>
  z.object({
    status: z.enum(['started', 'completed', 'failed']),
    messageId: z.string(),
    reason: z.string(),
    error: z.looseObject({ type: z.string(), message: z.string() }).optional().catch(undefined)
  })
)
const CANCELLED_COMPACTION_ERRORS = ['aborted', 'compaction.interrupted']

/** Only the /compact Orca sent; an auto-compaction from a queued prompt reports in the same drain. */
const compactionUpdate = (update: SessionUpdate): CompactionUpdate | undefined =>
  markedCompaction(update, true)

const autoCompaction = (update: SessionUpdate): CompactionUpdate | undefined =>
  markedCompaction(update, false)

// Mirrors OpenCode's own `compaction_update`, which hides a defect's multi-line cause.
function markedCompaction(update: SessionUpdate, manual: boolean): CompactionUpdate | undefined {
  const marker =
    update.sessionUpdate === 'session_info_update'
      ? compactionMarkerSchema.safeParse(update._meta?.['opencode/compaction']).data
      : undefined
  if (!marker || (marker.reason === 'manual') !== manual) {
    return undefined
  }
  const { status, messageId: compactionId, error } = marker
  if (status !== 'failed') {
    return { compactionId, status: status === 'started' ? 'in_progress' : status }
  }
  if (error && CANCELLED_COMPACTION_ERRORS.includes(error.type)) {
    return { compactionId, status: 'cancelled' }
  }
  const defect = error?.type === 'compaction.failed' && error.message.includes('\n')
  return {
    compactionId,
    status: 'failed',
    ...(error?.message && !defect ? { error: error.message } : {})
  }
}

const RETRY_META = 'opencode/retry'
const retrySchema = lazyZodSchema(() =>
  z.looseObject({
    attempt: z.number().optional().catch(undefined),
    error: z
      .looseObject({
        type: z.string().optional().catch(undefined),
        message: z.string().optional().catch(undefined),
        status: z.number().optional().catch(undefined)
      })
      .optional()
      .catch(undefined)
  })
)

// OpenCode reports each scheduled retry of a failed model call here, and null once its next step starts.
function providerRetry(update: SessionUpdate): AgentSessionProviderRetry | null | undefined {
  const meta = update.sessionUpdate === 'session_info_update' ? update._meta : undefined
  if (!meta || !Object.hasOwn(meta, RETRY_META)) {
    return undefined
  }
  if (meta[RETRY_META] === null) {
    return null
  }
  const { attempt, error } = retrySchema.safeParse(meta[RETRY_META]).data ?? {}
  return readProviderRetry({
    attempt,
    status: error?.status,
    cause: error?.message,
    error: error?.type === 'provider.rate-limit' ? 'rate_limit' : error?.type
  })
}

/** A CLI `model#variant` as the row that lists it: MiMo's own `model/variant` row, else the base
 *  model and effort. Null for a listed id or a variant the base model is known not to offer. */
const opencodeListedModelSelection: StructuredAgentListedSelection = (saved, listed) => {
  const model = saved.model
  if (!model || listed.some(({ id }) => id === model)) {
    return null
  }
  const hash = model.indexOf('#')
  if (hash <= 0 || hash === model.length - 1) {
    return null
  }
  const variant = model.slice(hash + 1)
  const variantRow = `${model.slice(0, hash)}/${variant}`
  if (listed.some(({ id }) => id === variantRow)) {
    return { ...saved, model: variantRow }
  }
  const base = listed.find(({ id }) => id === model.slice(0, hash))
  if (
    !base ||
    (base.effortsKnown !== false && !base.efforts.some(({ value }) => value === variant))
  ) {
    return null
  }
  const override = saved.effort
  const effort =
    override &&
    (base.effortsKnown === false || base.efforts.some(({ value }) => value === override))
      ? override
      : variant
  return { ...saved, model: base.id, effort }
}

export const OPENCODE_ACP_DIALECT: AcpDialect = {
  // Older OpenCode versions, Kilo and MiMo do not advertise steering, so they stay queue-only.
  sessionSteering: {
    ...ACP_EXTENSION_SESSION_STEERING,
    live: true,
    injectsCommandsAsText: true,
    steer: async (...steer) => {
      try {
        const outcome = await ACP_EXTENSION_SESSION_STEERING.steer(...steer)
        // Refused while its prompt runs on, maybe for subagents a cancel would stop.
        return outcome === 'promptRequired' || outcome === 'failed' ? 'turnEndRequired' : outcome
      } catch (error) {
        if (error instanceof AcpAgentError) {
          return 'turnEndRequired'
        }
        throw error
      }
    }
  },
  clientCapabilities: {
    elicitation: { form: {} },
    _meta: { [OPENCODE_CHILD_SESSION_CAPABILITY]: true }
  },
  // The ACP server validates the variant itself.
  chatModelSplitsVariant: true,
  listedSelection: opencodeListedModelSelection,
  childSessionStop: {
    supported: (initialized) => initialized.agentCapabilities?.sessionCapabilities?.close != null
  },
  compactionUpdate,
  autoCompaction,
  diffNullOldTextIsNewFile: true,
  effortChangesModel: true,
  interactionModes: { default: 'build', plan: 'plan' },
  linksFileMentions: true,
  normalizeToolUpdate,
  notification: (method, params) =>
    openCodeChildUpdate(method, params) ?? openCodeGoalNotification(method, params),
  promptFailure,
  providerRetry,
  sessionInOtherFolder,
  unknownModelOption
}

/** OpenCode live ACP dialect: Kilo and Mimo reuse `OPENCODE_ACP_DIALECT` without reactive wakes. */
export const OPENCODE_REACTIVE_ACP_DIALECT: AcpDialect = {
  ...OPENCODE_ACP_DIALECT,
  // A plugin permission hook's `message`.
  permissionContentIsReason: true,
  pinInitialModel: true,
  reactiveWakeups: true,
  // Settle pinned shells on reactive wake until upstream adds completion notices (anomalyco/opencode#67647).
  wakeSettlesBackgroundTasks: true,
  toolBackgroundTasks: opencodeToolBackgroundTasks,
  toolReceiptRunning: opencodeToolReceiptRunning
}
