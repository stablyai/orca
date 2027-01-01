import { isPredictionModelId } from '#shared/native-chat/prompt-suggestions/prompt-suggestion-predictor-config'
import {
  generationArgumentText,
  type GenerationArgument
} from '#shared/source-control/ai/generation/generation-argument'
import { conversationNameTaskPrompt } from '#shared/source-control/ai/generation/conversation-name-generation'
import {
  textGenerationFailure,
  textGenerationFailureCodeFields
} from '#shared/text-generation/text-generation-failure-copy'
import { runClaudeGenerationAttempts } from '#shared/text-generation/launch/claude-background-run-isolation'
import { stripPrefilledReasoningPreamble } from '#shared/source-control/ai/generation/commit-message-agent-output'
import type { CommandTemplateBackslash } from '#shared/source-control/ai/generation/commit-message-prompt'
import { isCustomAgentId } from '#shared/source-control/ai/generation/commit-message-agent-spec'
import {
  planCommitMessageGeneration,
  type CommitMessagePlan
} from '#shared/source-control/ai/generation/commit-message-plan'
import type { ResolvedSourceControlAiGenerationParams } from '#shared/source-control/ai/source-control-ai-operation-resolution'
import { openCodeVariantRetryPlan } from '#shared/source-control/ai/generation/opencode-generation-command'
import { cursorUnsupportedTrustRetryPlan } from './failures/cursor-unsupported-trust-retry'
import { copilotUnavailableModelRetryPlan } from './failures/copilot-unavailable-model-retry'
import { codexUnavailableModelRetryPlan } from './failures/codex-unavailable-model-retry'
import { planCodexDefaultModel } from './execution/codex-custom-provider-default-model'
import { withClaudeAccountOverrideReason } from './failures/claude-account-override-failure'
import { mergeCommandEnvironment } from '#shared/shell/launch/command-environment'
import { runLocalPlanForAgent } from './execution/source-control-local-generation'
import { sourceControlGenerationTimeoutMs } from './execution/source-control-generation-limits'
import { resolveGenerationBinary } from './execution/managed-generation-binary'
import {
  CANCELED_GENERATION_RESULT,
  runCancelableLocalGeneration
} from './execution/source-control-generation-lanes'
import { runOpenCodeTextTask } from '../opencode/text-tasks/opencode-text-task'
import { selectsExternalOpenCodeServer } from '../opencode/text-tasks/opencode-text-task-input'
import { cleanAgentAnswer, emptyResultFailure } from './failures/source-control-agent-failure'
import { runRemoteSourceControlPlan } from './execution/source-control-remote-generation'
import type {
  CommitMessageGenerationTarget,
  InternalTextGenerationResult,
  SpawnSourceControlAgent,
  TextGenerationOperation
} from './source-control-text-generation-types'

type GenerateParams = ResolvedSourceControlAiGenerationParams

export function commandBackslashMode(
  target: CommitMessageGenerationTarget,
  platform: NodeJS.Platform = process.platform
): CommandTemplateBackslash {
  return platform === 'win32' && target.kind === 'local' && !target.wslDistro ? 'literal' : 'escape'
}

function hasExplicitPredictionModel(params: GenerateParams): boolean {
  return !params.usesOrcaDefaultModel && !!params.model && isPredictionModelId(params.model)
}

export async function runGenerationRequest(input: {
  params: GenerateParams
  prompt: string
  systemPrompt?: string
  target: CommitMessageGenerationTarget
  operation: TextGenerationOperation
  spawnAgent: SpawnSourceControlAgent
  shouldExecute?: () => boolean
}): Promise<InternalTextGenerationResult> {
  if (input.operation === 'prompt-suggestion' && !hasExplicitPredictionModel(input.params)) {
    return {
      success: false,
      ...textGenerationFailure('noModelForAgent', { label: input.params.agentId })
    }
  }
  const params = {
    ...input.params,
    backslash: commandBackslashMode(input.target),
    toolFree: input.operation === 'dictation-cleanup' || input.operation === 'prompt-suggestion',
    ...(input.systemPrompt ? { systemPrompt: input.systemPrompt } : {})
  }
  const prompt =
    input.operation === 'conversation-name'
      ? conversationNameTaskPrompt(input.prompt)
      : input.prompt
  const planned = planCommitMessageGeneration(params, prompt)
  if (!planned.ok) {
    return { success: false, error: planned.error, ...textGenerationFailureCodeFields(planned) }
  }
  const codexDefaultModel =
    input.operation === 'prompt-suggestion'
      ? undefined
      : planCodexDefaultModel({ params, prompt, planned, target: input.target })
  // Chats already run Orca's copy of an agent the user hasn't installed; its text tasks must too.
  // The lookup awaits before the agent registers its cancel token, so the lane token covers it.
  const local = input.target.kind === 'local' ? input.target : null
  const openCodeArgs = planned.plan.openCodeTask?.runArgs
  const lookupTarget = openCodeArgs && selectsExternalOpenCodeServer(openCodeArgs) ? null : local
  const timeoutMs = sourceControlGenerationTimeoutMs(input.operation, params.agentId)
  const lookupStartedAt = Date.now()
  const resolvedBinary = lookupTarget
    ? await runCancelableLocalGeneration(
        input.operation,
        lookupTarget.cwd,
        (_isCanceled, signal) =>
          // Waiting for the provider here keeps a cancel that arrives during the config read.
          Promise.all([
            resolveGenerationBinary({
              agentId: params.agentId,
              agentCommandOverride: params.agentCommandOverride,
              plan: planned.plan,
              target: lookupTarget,
              useCwdForNative: true,
              signal
            }),
            codexDefaultModel?.firstPlan
          ]).then(([binary]) => binary),
        lookupTarget.laneId,
        timeoutMs
      )
    : null
  if (resolvedBinary !== null && typeof resolvedBinary !== 'string') {
    return resolvedBinary
  }
  // The lookup and the agent share one budget, so a timeout names all of it, never the remainder.
  const timedOut = {
    success: false as const,
    ...textGenerationFailure('timedOut', { seconds: timeoutMs / 1000 })
  }
  const lookupElapsedMs = lookupTarget ? Math.max(0, Date.now() - lookupStartedAt) : 0
  if (lookupElapsedMs >= timeoutMs) {
    return timedOut
  }
  if (lookupTarget && resolvedBinary === null) {
    return input.shouldExecute?.() === false
      ? CANCELED_GENERATION_RESULT
      : {
          success: false,
          ...textGenerationFailure('agentBinaryNotFound', {
            binary: planned.plan.binary,
            label: planned.plan.label
          })
        }
  }
  const remainingTimeoutMs = timeoutMs - lookupElapsedMs
  const localPlan = (result: Extract<typeof planned, { ok: true }>) =>
    input.target.kind === 'local'
      ? { ...result.plan, args: result.localArgs, binary: resolvedBinary ?? result.plan.binary }
      : result.plan
  const plainPlan = (plan: CommitMessagePlan<GenerationArgument>): CommitMessagePlan => ({
    ...plan,
    args: plan.args.map(generationArgumentText)
  })
  const firstPlan = codexDefaultModel ? await codexDefaultModel.firstPlan : planned
  const plan = localPlan(firstPlan)
  const launch = (
    plan: CommitMessagePlan<GenerationArgument>
  ): Promise<InternalTextGenerationResult> =>
    input.target.kind === 'remote'
      ? runRemoteSourceControlPlan({
          plan: plainPlan(plan),
          target: input.target,
          operation: input.operation,
          timeoutMs
        })
      : plan.openCodeTask
        ? runOpenCodeTextTask({
            plan: plainPlan(plan),
            target: input.target,
            operation: input.operation,
            spawnAgent: input.spawnAgent,
            shouldExecute: input.shouldExecute,
            timeoutMs: remainingTimeoutMs,
            legacyVariantFlag:
              input.params.agentId === 'opencode' && input.operation !== 'jira-issue-summary'
          })
        : runLocalPlanForAgent({
            agentId: input.params.agentId,
            plan,
            target: input.target,
            operation: input.operation,
            spawnAgent: input.spawnAgent,
            shouldExecute: input.shouldExecute,
            timeoutMs: remainingTimeoutMs
          })
  const execute = (
    plan: CommitMessagePlan<GenerationArgument>
  ): Promise<InternalTextGenerationResult> =>
    launch(plan).then((result) =>
      !result.success && result.errorCode === 'timedOut' ? { ...result, ...timedOut } : result
    )
  if (!codexDefaultModel) {
    return execute(plan)
  }
  let result = await runClaudeGenerationAttempts({
    agentId: input.params.agentId,
    canOmitEffort: Boolean(params.thinkingLevel),
    run: (attempt): Promise<InternalTextGenerationResult> => {
      if (
        attempt.strictMcp &&
        !attempt.legacyToolPolicy &&
        !attempt.omitEffort &&
        !attempt.omitSessionPersistence
      ) {
        return execute(plan)
      }
      // Old CLIs can't deny MCP tools by pattern, so a tool-free task stops rather than load them.
      if (params.toolFree && !attempt.strictMcp && attempt.legacyToolPolicy) {
        return Promise.resolve({
          success: false,
          ...textGenerationFailure('claudeCliCannotRunToolFree')
        })
      }
      const retry = planCommitMessageGeneration(
        attempt.omitEffort ? { ...params, thinkingLevel: undefined } : params,
        prompt,
        attempt
      )
      return retry.ok
        ? execute(localPlan(retry))
        : Promise.resolve({
            success: false,
            error: retry.error,
            ...textGenerationFailureCodeFields(retry)
          })
    },
    failedExit: (outcome) => (outcome.success ? undefined : outcome.failureOutput)
  })
  if (
    input.operation !== 'jira-issue-summary' &&
    !result.success &&
    input.params.agentId === 'opencode'
  ) {
    const retry = openCodeVariantRetryPlan(plan, result.failureOutput?.stderr ?? '')
    if (retry) {
      result = await execute(retry)
    }
  }
  if (!result.success && input.params.agentId === 'cursor') {
    const retry = cursorUnsupportedTrustRetryPlan(plan, result.failureOutput)
    if (retry) {
      result = await execute(retry)
    }
  }
  if (!result.success && input.params.agentId === 'copilot') {
    const retry = copilotUnavailableModelRetryPlan(plan, result.failureOutput)
    if (retry) {
      result = await execute(retry)
    }
  }
  if (!result.success && input.params.agentId === 'codex') {
    const retry = codexUnavailableModelRetryPlan(plan, params, result.failureOutput)
    if (retry) {
      const rerun = await execute(retry.plan)
      result =
        rerun.success || rerun.canceled
          ? rerun
          : {
              ...rerun,
              ...textGenerationFailure('planModelUnavailable', {
                model: retry.refusedModel,
                label: 'Codex'
              }),
              // What Codex's own default then hit, for the details view.
              errorDetail: rerun.error
            }
    } else {
      const rerun = codexDefaultModel.planAfterUnroutedModel(firstPlan, result.failureOutput)
      result = rerun ? await execute(localPlan(rerun)) : result
    }
  }
  if (!result.success && input.params.agentId === 'claude' && local && !local.wslDistro) {
    const env = mergeCommandEnvironment(local.env, plan.env, process.platform)
    result = withClaudeAccountOverrideReason(result, env)
  }
  // Custom raw models can omit the opening think tag; built-in replies may mention it literally. PR JSON strips only after parsing fails.
  if (
    !result.success ||
    !isCustomAgentId(input.params.agentId) ||
    input.operation === 'pull-request-fields' ||
    input.operation === 'jira-issue-summary' ||
    input.operation === 'bot-suggestions'
  ) {
    return result
  }
  const answer = stripPrefilledReasoningPreamble(result.rawOutput)
  if (answer === result.rawOutput) {
    return result
  }
  const rawOutput = cleanAgentAnswer(answer, input.operation)
  return rawOutput
    ? { ...result, rawOutput }
    : { success: false, ...emptyResultFailure(input.operation, plan.label) }
}
