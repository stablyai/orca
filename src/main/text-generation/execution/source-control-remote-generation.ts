import type { CommitMessagePlan } from '../../../shared/source-control/ai/generation/commit-message-plan'
import { isSshRequestOutcomeUnverifiable } from '../../ssh/protocol/ssh-channel-multiplexer'
import { WINDOWS_BATCH_UNSAFE_ARGUMENTS_ERROR } from '../../../shared/shell/launch/windows-batch-spawn'
import {
  finalizeFromAgentOutput,
  userFacingUnsafeWindowsBatchArgs
} from '../failures/source-control-agent-failure'
import { textGenerationFailure } from '../../../shared/text-generation/text-generation-failure-copy'
import type {
  InternalTextGenerationResult,
  RemoteCommitMessageExecResult,
  RemoteGenerationTarget,
  TextGenerationOperation
} from '../source-control-text-generation-types'

export async function runRemoteSourceControlPlan(input: {
  plan: CommitMessagePlan
  target: RemoteGenerationTarget
  operation: TextGenerationOperation
  timeoutMs: number
}): Promise<InternalTextGenerationResult> {
  const { plan, target, operation, timeoutMs } = input
  let result: RemoteCommitMessageExecResult
  try {
    result = await target.execute(plan, target.cwd, timeoutMs, operation)
  } catch (error) {
    console.error('[commit-message] Remote generator request failed:', error)
    if (isSshRequestOutcomeUnverifiable(error)) {
      return {
        success: false,
        error: `${plan.label} took longer than ${timeoutMs / 1000}s to respond and may still be running on the remote host.`
      }
    }
    return {
      success: false,
      error: `${plan.label} could not be reached on the ${target.missingBinaryLocation}. Try again after the SSH connection recovers.`
    }
  }
  if (result.spawnError) {
    if (result.spawnError === WINDOWS_BATCH_UNSAFE_ARGUMENTS_ERROR) {
      return {
        success: false,
        ...userFacingUnsafeWindowsBatchArgs(plan.label)
      }
    }
    if (/ENOENT/i.test(result.spawnError)) {
      return {
        success: false,
        error: `${plan.binary} not found on the ${target.missingBinaryLocation}. Install ${plan.label} there.`
      }
    }
    console.error('[commit-message] Remote generator spawn failed:', result.spawnError)
    return {
      success: false,
      error: `${plan.label} could not be started on the ${target.missingBinaryLocation}. Check the agent command there and try again.`
    }
  }
  if (result.canceled) {
    return { success: false, error: 'Generation canceled.', canceled: true }
  }
  if (result.timedOut) {
    return {
      success: false,
      error: textGenerationFailure('timedOut', {
        seconds: timeoutMs / 1000
      }).error
    }
  }
  return finalizeFromAgentOutput({
    code: result.exitCode,
    stdout: result.stdout,
    stderr: result.stderr,
    label: plan.label,
    outputFormat: plan.outputFormat,
    operation,
    includeLocalMacDnsHint: false
  })
}
