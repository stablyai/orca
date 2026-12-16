import type { TuiAgent } from '../../../../../../../../shared/agent-launch/catalog/tui-agent'
import { tuiAgentDisplayName } from '../../../../../../../../shared/agent-launch/catalog/tui-agent-display-names'
import type { AgentSessionModelOption } from '../../../../../../../../shared/agent-session/options/model-catalog/agent-session-model-option'
import { stripAnsiEscapeSequences } from '../../../../../../../../shared/terminal/protocol/escape/ansi-escape-sequences'
import { toSafeDisplayLine } from '../../../../../../../../shared/text/display-text-safety'
import { ellipsizeCodeUnits } from '../../../../../../../../shared/text/surrogate-safe-text-slice'
import { antigravityListedFamilySelection } from '../../../../../../../acp/acp-dialects/antigravity-dialect'
import { CURSOR_ACP_DIALECT } from '../../../../../../../acp/acp-dialects/cursor-dialect'
import { DSH_ACP_DIALECT } from '../../../../../../../acp/acp-dialects/dsh-dialect'
import { QODER_ACP_DIALECT } from '../../../../../../../acp/acp-dialects/qoder-dialect'
import { QODER_CN_ACP_DIALECT } from '../../../../../../../acp/acp-dialects/qoder-cn-dialect'
import type { OrchestrationWorkerLaunchReceipt } from './worker-launch-preferences'
import { OrchestrationError } from '../../../../../../orchestration/orchestration-error'
import type { WorkerStructuredSession } from '../placement/worker-surface-factory'

const MAX_WARNING_MODEL_CHARS = 120
const MAX_ERROR_SCAN_CHARS = 2048

// Excludes auth, account-tier/entitlement, permission, config/file, and non-model option diagnostics.
const MODEL_NOT_FOUND_EXCLUSION =
  /\b(?:not signed in|sign[\s-]in|unauthenticated|unauthorized|invalid api key|api key|authentication|credentials?|oauth|token expired|account|subscription|tier|plan|billing|credits?|quota|entitled|entitlement|upgrade your plan|do not have access|don't have access|no access|access denied|organization|enterprise|allowlist|waitlist|permission denied|insufficient permissions|configuration|config|file|path|option|parameter|reasoning[_\s-]?effort|effort|thinking[_\s-]?level|fast[_\s-]?mode|service[_\s-]?tier|permission[_\s-]?mode|sandbox|approval)\b/i

const EXPLICIT_MODEL_NOT_FOUND =
  /\b(?:unknown model(?: id| key)?|model[_\s-]?not[_\s-]?found|invalid model(?: id| name)?|not a valid model|unrecognized model|no such model)\b/i

// Dots inside versioned/dotted model IDs (e.g. gpt-6.3-astra, claude-5.2) are followed by non-whitespace.
const SCOPED_MODEL_NOT_FOUND =
  /\bmodel\b(?:[^\n.]|\.(?=\S)){0,120}\b(?:does not exist|was not found|not found)\b/i

type PreambleRejectionData = {
  failureKind?: string
  agentUpdate?: string
  failureDetail?: string
}

export function sanitizeWarningModelLabel(model: string): string | undefined {
  const safe = toSafeDisplayLine(stripAnsiEscapeSequences(model))
  return safe ? ellipsizeCodeUnits(safe, MAX_WARNING_MODEL_CHARS) : undefined
}

export function formatWorkerModelNotFoundWarning(
  agent: string | undefined,
  model?: string | null,
  confidence: 'not-found' | 'unavailable' = 'not-found'
): string {
  const agentName = agent ? (tuiAgentDisplayName(agent) ?? agent) : undefined
  if (!agentName) {
    return 'The user may need to update their CLI to use this model.'
  }
  const safeModel = model ? sanitizeWarningModelLabel(model) : undefined
  const verb = confidence === 'not-found' ? 'find' : 'use'
  return safeModel
    ? `${agentName} could not ${verb} model ${safeModel}. The user may need to update their ${agentName} CLI.`
    : `${agentName} could not ${verb} the selected model. The user may need to update their ${agentName} CLI.`
}

function readPreambleRejectionData(data: unknown): PreambleRejectionData {
  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    return {}
  }
  return {
    failureKind:
      'failureKind' in data && typeof data.failureKind === 'string' ? data.failureKind : undefined,
    agentUpdate:
      'agentUpdate' in data && typeof data.agentUpdate === 'string' ? data.agentUpdate : undefined,
    failureDetail:
      'failureDetail' in data && typeof data.failureDetail === 'string'
        ? data.failureDetail
        : undefined
  }
}

function isRequestedModelListed(
  agent: TuiAgent,
  modelId: string,
  models: readonly AgentSessionModelOption[]
): boolean {
  if (models.some((row) => row.id === modelId)) {
    return true
  }
  if (agent === 'claude') {
    return (
      modelId === 'default' ||
      models.some((row) => 'resolvedModel' in row && row.resolvedModel === modelId)
    )
  }
  if (agent === 'antigravity') {
    return Boolean(antigravityListedFamilySelection({ model: modelId }, models))
  }
  if (agent === 'cursor') {
    const mapped = CURSOR_ACP_DIALECT.chatModelIds?.get(modelId) ?? modelId
    return (
      models.some((row) => row.id === mapped) ||
      Boolean(CURSOR_ACP_DIALECT.unlistedChatModel?.(modelId, models))
    )
  }
  if (agent === 'dsh') {
    return Boolean(DSH_ACP_DIALECT.unlistedChatModel?.(modelId, models))
  }
  if (agent === 'qoder') {
    return Boolean(QODER_ACP_DIALECT.unlistedChatModel?.(modelId, models))
  }
  if (agent === 'qoder-cn') {
    return Boolean(QODER_CN_ACP_DIALECT.unlistedChatModel?.(modelId, models))
  }
  return false
}

function sessionCatalogModelStatus(
  structuredSession: WorkerStructuredSession | null,
  agent: TuiAgent,
  requestedModel: string
): 'listed' | 'missing' | 'unknown' {
  const models = structuredSession?.host.deps.modelCatalog?.peek(
    structuredSession.identity.sessionId,
    true
  )?.models
  if (!models || models.length === 0) {
    return 'unknown'
  }
  return isRequestedModelListed(agent, requestedModel, models) ? 'listed' : 'missing'
}

export function isModelNotFoundProviderRejection(message: string): boolean {
  const text = message.slice(0, MAX_ERROR_SCAN_CHARS)
  if (MODEL_NOT_FOUND_EXCLUSION.test(text)) {
    return false
  }
  return EXPLICIT_MODEL_NOT_FOUND.test(text) || SCOPED_MODEL_NOT_FOUND.test(text)
}

export function workerModelNotFoundStartWarning(args: {
  error: unknown
  structuredSession: WorkerStructuredSession | null
  agent?: TuiAgent | null
  requestedModel?: string | null
  requestedEffort?: string | null
  launch?: OrchestrationWorkerLaunchReceipt
}): string | undefined {
  const selection = args.launch?.effective ?? args.launch?.requested
  const agent = args.agent ?? selection?.agent ?? args.launch?.requested?.agent ?? undefined
  const requestedModel = args.requestedModel ?? selection?.model ?? args.launch?.requested?.model
  const requestedEffort =
    args.requestedEffort ?? selection?.effort ?? args.launch?.requested?.effort
  const { error, structuredSession } = args
  if (
    !(error instanceof OrchestrationError) ||
    error.code !== 'dispatch_preamble_undelivered' ||
    !agent ||
    !requestedModel
  ) {
    return undefined
  }
  const { failureKind, agentUpdate, failureDetail } = readPreambleRejectionData(error.data)
  if ((failureKind !== 'modelUnavailable' && failureKind !== 'providerRejected') || agentUpdate) {
    return undefined
  }
  const catalogStatus = sessionCatalogModelStatus(structuredSession, agent, requestedModel)
  if (catalogStatus === 'listed') {
    return undefined
  }
  if (failureKind === 'modelUnavailable') {
    // Effort refusals on ACP replacement restore format detail as "<label> (<effort>)".
    if (requestedEffort && failureDetail?.endsWith(`(${requestedEffort})`)) {
      return undefined
    }
    return formatWorkerModelNotFoundWarning(
      agent,
      requestedModel,
      catalogStatus === 'missing' && agent !== 'omp' ? 'not-found' : 'unavailable'
    )
  }
  if (isModelNotFoundProviderRejection(error.message)) {
    return formatWorkerModelNotFoundWarning(agent, requestedModel, 'not-found')
  }
  return undefined
}
