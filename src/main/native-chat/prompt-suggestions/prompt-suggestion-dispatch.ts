import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import type { PredictionReport } from '#shared/native-chat/prompt-suggestions/prompt-suggestion-predictor-config'
import type { AgentSessionJournal } from '../agent-session-journal/store/journal-store'
import { predictionRoute, resolveSidecarCandidate } from './prediction-route'
import { startPredictionAttempt } from './prediction-report'
import { readAndCompilePromptSuggestionContext } from './prompt-suggestion-context-compiler'
import {
  runSidecarPromptSuggestion,
  type SidecarPromptSuggestionRunInput
} from './prompt-suggestion-sidecar-runner'
import {
  consumePrediction,
  warmPredictionPrefix,
  type PredictionCapability,
  type PredictionUsage
} from './session-prediction'
import type {
  StructuredPromptSuggestionControllerDeps,
  StructuredPromptSuggestionControllerSettings
} from './structured-prompt-suggestion-wiring'

export const WARM_PREFIX_LIFETIME_MS = 60_000

type Offer = Exclude<PredictionCapability, { kind: 'blocked' }>
type PredictionPlan = { report: PredictionReport } & (
  | { kind: 'skip' }
  | { kind: 'current'; capability: Offer; summary?: string }
  | { kind: 'fallback'; request: SidecarPromptSuggestionRunInput }
)

type DispatchContext = {
  deps: StructuredPromptSuggestionControllerDeps
  settings: StructuredPromptSuggestionControllerSettings
  record: AgentSessionRecord
  journal: AgentSessionJournal
  turnId: string
  allowSession: boolean
  current: () => boolean
  signal: AbortSignal
}

async function readSummary({ journal, signal, turnId, current }: DispatchContext) {
  const compiled = await readAndCompilePromptSuggestionContext(journal.reads, { signal })
  if (
    !compiled ||
    compiled.latestTurnId !== turnId ||
    compiled.hasPendingInteraction ||
    !current()
  ) {
    return null
  }
  return compiled.conversationStateXml
}

// Prepare a single source. Once a capability owns the turn, no failure can select a fallback.
export async function preparePrediction(
  ctx: DispatchContext,
  capability: Offer | null | undefined
): Promise<PredictionPlan | null> {
  const { deps, settings, record, signal, current } = ctx
  const report: PredictionReport = {
    agent: record.provider,
    source: capability?.kind ?? 'fallback',
    status: 'unsupported'
  }
  if (capability) {
    if (capability.kind !== 'native' && (!ctx.allowSession || !capability.current())) {
      return null
    }
    report.requested = capability.model ? `${capability.provider}/${capability.model}` : undefined
    report.effort = capability.effort
    if (capability.kind !== 'isolated') {
      return { kind: 'current', capability, report }
    }
    const summary = await readSummary(ctx)
    return summary ? { kind: 'current', capability, report, summary } : null
  }

  const config = settings.nativeChatPromptSuggestionPredictor
  const candidate = resolveSidecarCandidate(config, settings.disabledTuiAgents)
  if (!candidate) {
    if (config?.mode === 'agent' && !config.model) {
      report.status = 'model-required'
    }
    return { kind: 'skip', report }
  }
  report.agent = candidate.agentId
  report.requested = candidate.model
  const grant = settings.nativeChatPredictionPolicy?.authorizedRoute
  if (!grant || grant !== predictionRoute(settings)) {
    report.status = 'authorization-required'
    return { kind: 'skip', report }
  }
  const summary = await readSummary(ctx)
  if (!summary) {
    return null
  }
  const cwd = await waitForPromiseWithSignal(
    deps.resolveWorkspacePath(record.location.workspaceId),
    signal
  )
  if (!cwd) {
    return null
  }
  if (candidate.agentId === 'claude' || candidate.agentId === 'codex') {
    report.effort = 'low'
  }
  return {
    kind: 'fallback',
    report,
    request: {
      record,
      cwd,
      candidate,
      settings,
      stateDirectory: deps.stateDirectory,
      conversationStateXml: summary,
      generateNativeText: deps.generateNativeText,
      agentEnvResolvers: deps.getAgentEnvResolvers?.(),
      signal,
      shouldExecute: () =>
        current() && deps.isEnabled() && grant === predictionRoute(deps.getSettings())
    }
  }
}

type DispatchResult = {
  usage?: PredictionUsage
  actual?: string
  coldRoute?: string
} & (
  | { status: 'ok'; text?: string }
  | { status: 'unsupported' | 'failed' | 'cancelled' | 'model-mismatch' | 'cold-cache' }
)

export async function dispatchPrediction(
  plan: Exclude<PredictionPlan, { kind: 'skip' }>,
  signal: AbortSignal,
  identity: string,
  coldRoute?: string
): Promise<DispatchResult> {
  if (plan.kind === 'fallback') {
    const outcome = await runSidecarPromptSuggestion(plan.request)
    return outcome.kind === 'ok'
      ? { status: 'ok', text: outcome.output }
      : { status: outcome.kind === 'unavailable' ? 'unsupported' : outcome.kind }
  }
  const { capability, summary, report } = plan
  const route = JSON.stringify([identity, capability.provider, capability.model])
  if (
    capability.kind === 'session' &&
    (Date.now() - capability.completedAt > WARM_PREFIX_LIFETIME_MS ||
      coldRoute === route ||
      !warmPredictionPrefix(report.agent, capability.previousUsage, capability.context))
  ) {
    return { status: 'cold-cache' }
  }
  startPredictionAttempt()
  const result = await consumePrediction(capability, signal, summary)
  const { usage } = result
  if (
    result.status === 'ok' &&
    capability.kind === 'session' &&
    usage?.input !== undefined &&
    usage.cacheRead !== undefined &&
    usage.cacheWrite !== undefined &&
    usage.output !== undefined &&
    !warmPredictionPrefix(report.agent, usage)
  ) {
    return { ...result, coldRoute: route }
  }
  return result
}
