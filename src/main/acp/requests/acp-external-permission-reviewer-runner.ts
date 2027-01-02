// Runs any configured Orca agent in strictly tool-free mode to evaluate an ACP permission request.
import { mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import {
  getCommitMessageAgentSpec,
  isNamingOnlyTextAgent
} from '#shared/source-control/ai/generation/commit-message-agent-spec'
import { resolveExternalPermissionReviewerSelection } from '#shared/settings/external-permission-reviewer-model-selection'
import { LOCAL_COMMIT_MESSAGE_HOST_KEY } from '#shared/source-control/ai/generation/commit-message-host-key'
import {
  getDiscoveredModels,
  getFreshAccountModelListing,
  getTextGenerationModels
} from '#shared/source-control/ai/settings/source-control-ai-model-selection'
import { normalizeSourceControlAiSettings } from '#shared/source-control/ai/settings/source-control-ai-settings'
import { sliceAtCodeUnitLimit } from '#shared/text/surrogate-safe-text-slice'
import { resolveGenerationTarget } from '../../agent-hooks/first-work/first-work-generation-target'
import type { StructuredAgentSessionLogger } from '../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import { runGenerationRequest } from '../../text-generation/agent-generation-request'
import type { CommitMessageAgentEnvironmentResolvers } from '../../text-generation/execution/commit-message-agent-environment'
import { spawnSourceControlAgent } from '../../text-generation/execution/source-control-agent-launch'
import { cancelLocalGeneration } from '../../text-generation/execution/source-control-generation-lanes'
import type { AcpRequestPresentation } from '../acp-dialects/acp-dialect'
import { buildExternalPermissionReviewPrompt } from './acp-external-permission-reviewer-prompt'
import {
  EXTERNAL_PERMISSION_REVIEW_TIMEOUT_MS,
  NON_TOOL_FREE_REVIEWER_AGENTS,
  parseExternalPermissionReviewOutput,
  type AcpExternalPermissionReviewer,
  type ExternalPermissionReviewInput,
  type ExternalPermissionReviewResult
} from './acp-external-permission-reviewer-protocol'

const MAX_ESCALATION_REASON_CHARS = 240
let reviewCounter = 0

type ExternalPermissionReviewerRuntimeSettings = Pick<
  GlobalSettings,
  'externalPermissionReviewer' | 'sourceControlAi' | 'commitMessageAi'
>

export type ExternalPermissionReviewerRunnerDeps = {
  getSettings?: () => ExternalPermissionReviewerRuntimeSettings
  getAgentEnvResolvers?: () => CommitMessageAgentEnvironmentResolvers | undefined
  logger?: Pick<StructuredAgentSessionLogger, 'warn'>
}

function reviewerEmptyFolder(): string {
  return join(tmpdir(), 'orca-permission-reviewer')
}

function clampEscalationReason(reason: string): string {
  const singleLine = reason.replace(/\s+/gu, ' ').trim()
  return sliceAtCodeUnitLimit(singleLine, MAX_ESCALATION_REASON_CHARS)
}

function resolveReviewerModelAndThinking(
  agentId: TuiAgent,
  input: ExternalPermissionReviewInput,
  deps?: ExternalPermissionReviewerRunnerDeps
): { model: string; thinkingLevel?: string } {
  const spec = getCommitMessageAgentSpec(agentId)!
  const settings = deps?.getSettings?.()
  const source = normalizeSourceControlAiSettings(
    settings?.sourceControlAi,
    settings?.commitMessageAi
  )
  const freshListing = getFreshAccountModelListing(
    source,
    settings?.commitMessageAi,
    LOCAL_COMMIT_MESSAGE_HOST_KEY,
    agentId
  )
  const discovered = freshListing
    ? null
    : getDiscoveredModels(source, settings?.commitMessageAi, LOCAL_COMMIT_MESSAGE_HOST_KEY, agentId)
  const listing = freshListing ?? (discovered && discovered.length > 0 ? discovered : null)
  const availableModels =
    listing ??
    getTextGenerationModels(
      spec.models,
      source,
      settings?.commitMessageAi,
      LOCAL_COMMIT_MESSAGE_HOST_KEY,
      agentId
    )
  const resolved = resolveExternalPermissionReviewerSelection({
    agentId,
    explicitModel: input.settings.model,
    explicitThinkingLevel: input.settings.thinkingLevel,
    listing,
    availableModels,
    fallbackDefaultModelId: spec.defaultModelId
  })
  return resolved.thinkingLevel
    ? { model: resolved.model, thinkingLevel: resolved.thinkingLevel }
    : { model: resolved.model }
}

async function withTimeoutAndAbort<T>(
  work: () => Promise<T>,
  signal: AbortSignal,
  timeoutMs: number,
  onCancel?: () => void
): Promise<T | null> {
  if (signal.aborted) {
    return null
  }
  return new Promise<T | null>((resolve, reject) => {
    let settled = false
    const finish = (fn: () => void): void => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timer)
      signal.removeEventListener('abort', handleAbort)
      fn()
    }
    const handleAbort = (): void => {
      onCancel?.()
      finish(() => resolve(null))
    }
    const timer = setTimeout(() => {
      onCancel?.()
      finish(() => resolve(null))
    }, timeoutMs)
    signal.addEventListener('abort', handleAbort, { once: true })
    work().then(
      (value) => finish(() => resolve(value)),
      (error) => finish(() => reject(error))
    )
  })
}

export async function reviewAcpPermissionWithExternalAgent(
  input: ExternalPermissionReviewInput,
  deps?: ExternalPermissionReviewerRunnerDeps
): Promise<ExternalPermissionReviewResult> {
  if (input.signal.aborted) {
    return { decision: 'escalate', reason: 'External permission reviewer skipped.' }
  }
  const reviewerAgentId = input.settings.agentId.trim()
  if (
    !isTuiAgent(reviewerAgentId) ||
    isNamingOnlyTextAgent(reviewerAgentId) ||
    NON_TOOL_FREE_REVIEWER_AGENTS.has(reviewerAgentId)
  ) {
    return {
      decision: 'escalate',
      reason: `Configured external permission reviewer (${reviewerAgentId}) is unsupported.`
    }
  }
  const spec = getCommitMessageAgentSpec(reviewerAgentId)
  if (!spec) {
    return {
      decision: 'escalate',
      reason: `Configured external permission reviewer (${reviewerAgentId}) cannot run headless text tasks.`
    }
  }
  const prompt = buildExternalPermissionReviewPrompt({
    agent: input.agent,
    cwd: input.cwd,
    request: input.request,
    policy: input.settings.policy,
    ...(input.context ? { context: input.context } : {}),
    ...(input.scriptPreview ? { scriptPreview: input.scriptPreview } : {})
  })
  if (prompt === null) {
    return {
      decision: 'escalate',
      reason: 'Action payload exceeds external permission reviewer safety bounds.'
    }
  }
  try {
    const cwd = reviewerEmptyFolder()
    await mkdir(cwd, { recursive: true })
    const preparedTarget = deps?.getAgentEnvResolvers
      ? await resolveGenerationTarget({ worktreeId: '', cwd }, reviewerAgentId, {
          getAgentEnvResolvers: deps.getAgentEnvResolvers,
          getGenerationRuntime: () => ({ kind: 'host' })
        })
      : { kind: 'local' as const, cwd }
    if (!preparedTarget || preparedTarget.kind !== 'local') {
      const reason = 'External permission reviewer environment could not be prepared.'
      deps?.logger?.warn(reason, { scope: 'permission-review', reviewerAgent: reviewerAgentId })
      return { decision: 'escalate', reason }
    }
    const laneId = `perm-review-${++reviewCounter}`
    const { model, thinkingLevel } = resolveReviewerModelAndThinking(reviewerAgentId, input, deps)
    // Never inherit paired-browser-writable agentCmdOverrides; resolve only the default/managed binary.
    const result = await withTimeoutAndAbort(
      () =>
        runGenerationRequest({
          params: {
            agentId: reviewerAgentId,
            model,
            ...(thinkingLevel ? { thinkingLevel } : {})
          },
          prompt,
          target: { ...preparedTarget, laneId },
          operation: 'permission-review',
          spawnAgent: spawnSourceControlAgent,
          shouldExecute: () => !input.signal.aborted
        }),
      input.signal,
      EXTERNAL_PERMISSION_REVIEW_TIMEOUT_MS,
      () => cancelLocalGeneration('permission-review', cwd, laneId)
    )
    if (!result || !result.success) {
      const reason = clampEscalationReason(
        result?.error ?? 'External permission reviewer timed out or was canceled.'
      )
      deps?.logger?.warn('External permission reviewer failed', {
        scope: 'permission-review',
        reviewerAgent: reviewerAgentId,
        model,
        reason
      })
      return { decision: 'escalate', reason }
    }
    const parsed = parseExternalPermissionReviewOutput(result.rawOutput)
    if (parsed.decision === 'escalate' || parsed.decision === 'deny') {
      deps?.logger?.warn(
        parsed.decision === 'deny'
          ? 'External permission reviewer blocked action'
          : 'External permission reviewer escalated',
        {
          scope: 'permission-review',
          reviewerAgent: reviewerAgentId,
          model,
          reason: parsed.reason,
          ...(parsed.guidance ? { guidance: parsed.guidance } : {})
        }
      )
    }
    return parsed
  } catch (error) {
    const reason = clampEscalationReason(
      error instanceof Error ? error.message : 'External permission reviewer failed.'
    )
    deps?.logger?.warn('External permission reviewer threw', {
      scope: 'permission-review',
      reviewerAgent: reviewerAgentId,
      reason
    })
    return { decision: 'escalate', reason }
  }
}

export function formatExternalPermissionReviewerAgentLabel(reviewerAgent: string): string {
  return isTuiAgent(reviewerAgent)
    ? (getCommitMessageAgentSpec(reviewerAgent)?.label ?? reviewerAgent)
    : reviewerAgent
}

export function withExternalPermissionReviewerNote(
  presentation: AcpRequestPresentation,
  reviewerAgent: string,
  reason: string,
  decision: 'deny' | 'escalate' = 'escalate'
): AcpRequestPresentation {
  if (presentation.body.kind !== 'approval') {
    return presentation
  }
  const trimmed = reason.trim()
  if (!trimmed) {
    return presentation
  }
  const label = formatExternalPermissionReviewerAgentLabel(reviewerAgent)
  const note =
    decision === 'deny'
      ? `External reviewer (${label}) blocked: ${trimmed}`
      : `External reviewer (${label}): ${trimmed}`
  const decisionReason = presentation.body.decisionReason
    ? `${presentation.body.decisionReason}\n${note}`
    : note
  return {
    ...presentation,
    body: { ...presentation.body, decisionReason }
  }
}

export function createStructuredExternalPermissionReviewer(
  deps: Required<
    Pick<ExternalPermissionReviewerRunnerDeps, 'getSettings' | 'getAgentEnvResolvers'>
  > &
    Pick<ExternalPermissionReviewerRunnerDeps, 'logger'>
): AcpExternalPermissionReviewer {
  return {
    readSettings: () => deps.getSettings().externalPermissionReviewer,
    review: (input) => reviewAcpPermissionWithExternalAgent(input, deps)
  }
}
