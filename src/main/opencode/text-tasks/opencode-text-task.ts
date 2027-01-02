import { mergeCommandEnvironment } from '#shared/shell/launch/command-environment'
import { textGenerationFailure } from '#shared/text-generation/text-generation-failure-copy'
import { cleanAgentAnswer } from '../../text-generation/failures/source-control-agent-failure'
import { wslDistroForCommand } from '#shared/file-access/wsl-paths'
import type { CommitMessagePlan } from '#shared/source-control/ai/generation/commit-message-plan'
import { OpenCodeTextTaskError, runOwnedOpenCodeTextTask } from './opencode-owned-text-task'
import { runOpenCodeWslTextTask } from './wsl/opencode-wsl-text-task'
import { killSourceControlAgentProcess } from '../../text-generation/execution/source-control-agent-termination'
import {
  clearLocalGenerationCancelToken,
  localGenerationLaneKey,
  setLocalGenerationCancelToken
} from '../../text-generation/execution/source-control-generation-lanes'
import { processEnvWithoutAgentSession } from '#shared/agent-launch/startup/parent-agent-session-env'
import { SOURCE_CONTROL_GENERATION_TIMEOUT_MS } from '../../text-generation/execution/source-control-generation-limits'
import { createPausableDeadline } from '../../provider-process/provider-child'
import type {
  InternalTextGenerationResult,
  LocalGenerationTarget,
  SpawnSourceControlAgent,
  TextGenerationOperation
} from '../../text-generation/source-control-text-generation-types'

export async function runOpenCodeTextTask(input: {
  plan: CommitMessagePlan
  target: LocalGenerationTarget
  operation: TextGenerationOperation
  spawnAgent: SpawnSourceControlAgent
  shouldExecute?: () => boolean
  legacyVariantFlag?: boolean
  timeoutMs?: number
}): Promise<InternalTextGenerationResult> {
  const task = input.plan.openCodeTask
  if (!task || input.plan.stdinPayload === null) {
    return {
      success: false,
      ...textGenerationFailure('agentCouldNotStart', { label: input.plan.label })
    }
  }
  const canceled = new AbortController()
  const totalTimeoutMs = input.timeoutMs ?? SOURCE_CONTROL_GENERATION_TIMEOUT_MS
  // WSL runtime preparation counts against this deadline too; it is not a separate budget.
  const deadline = createPausableDeadline(
    totalTimeoutMs,
    () => new Error('OpenCode text task timed out')
  )
  const signal = AbortSignal.any([canceled.signal, deadline.signal])
  const cancel = () => canceled.abort()
  const spawnAgent: SpawnSourceControlAgent = (request) => {
    const starting = Promise.withResolvers<void>()
    deadline.hold({ ready: starting.promise })
    try {
      const child = input.spawnAgent(request)
      deadline.hold(child)
      return child
    } finally {
      starting.resolve()
    }
  }
  const lane = localGenerationLaneKey(input.operation, input.target.cwd, input.target.laneId)
  setLocalGenerationCancelToken(lane, cancel)
  try {
    if (input.shouldExecute?.() === false) {
      cancel()
      canceled.signal.throwIfAborted()
    }
    const distro =
      process.platform === 'win32'
        ? wslDistroForCommand(input.target.cwd, input.target.wslDistro)
        : null
    const common = {
      binary: input.plan.binary,
      prefixArgs: task.prefixArgs,
      cwd: input.target.cwd,
      prompt: input.plan.stdinPayload,
      runArgs: task.runArgs,
      legacyVariantFlag: input.legacyVariantFlag,
      operation: input.operation,
      signal
    }
    const rawOutput = distro
      ? await runOpenCodeWslTextTask(
          {
            ...common,
            distro,
            env: input.target.env,
            commandEnv: input.plan.env,
            timeoutMs: totalTimeoutMs,
            shouldExecute: input.shouldExecute
          },
          { spawnAgent }
        )
      : await runOwnedOpenCodeTextTask({
          ...common,
          env:
            mergeCommandEnvironment(input.target.env, input.plan.env, process.platform) ??
            processEnvWithoutAgentSession(),
          spawn: spawnAgent,
          holdDeadline: deadline.hold,
          stop: killSourceControlAgentProcess,
          shouldExecute: input.shouldExecute
        })
    const cleaned = cleanAgentAnswer(rawOutput, input.operation)
    if (!cleaned) {
      throw new OpenCodeTextTaskError('session')
    }
    return { success: true, rawOutput: cleaned, agentLabel: input.plan.label }
  } catch (error) {
    if (
      canceled.signal.aborted ||
      (error instanceof OpenCodeTextTaskError && error.stage === 'superseded')
    ) {
      return { success: false, error: 'Generation canceled.', canceled: true }
    }
    return {
      success: false,
      ...(deadline.signal.aborted
        ? textGenerationFailure('timedOut', {
            seconds: totalTimeoutMs / 1000
          })
        : textGenerationFailure(
            error instanceof OpenCodeTextTaskError && error.stage === 'session'
              ? 'agentReportedError'
              : 'agentCouldNotStart',
            { label: input.plan.label }
          ))
    }
  } finally {
    deadline.dispose()
    clearLocalGenerationCancelToken(lane, cancel)
  }
}
