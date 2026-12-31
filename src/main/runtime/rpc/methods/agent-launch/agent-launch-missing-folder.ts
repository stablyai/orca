import type { AgentLaunchParams } from '#shared/rpc-contract/agent-launch/agent-launch-params'
import {
  isMissingWorkingDirectoryError,
  validateWorkingDirectoryAsync
} from '../../../../providers/working-directory/validation'
import { OrchestrationError } from '../../../orchestration/orchestration-error'
import type { RpcContext } from '../../core'
import { launchScope } from '../workspaces/agent-start-stopped-distro'
import { isRecordedOperation } from './agent-launch-tab-publication'

const FOLDER_CHECK_TIMEOUT_MS = 2_000

/** A chat says itself that its folder is gone, but an agent that hands work over with a command
 *  never opens that chat: it takes the stored prompt for a started one. */
export async function refuseCommandLaunchInMissingFolder(
  params: AgentLaunchParams,
  context: RpcContext
): Promise<void> {
  const { target } = params
  if (
    target.kind !== 'existing' ||
    params.reuseTerminal ||
    !context.orchestrationCompatibilityEvidence ||
    isRecordedOperation(params, context)
  ) {
    return
  }
  // A workspace that cannot be found is the launch's to report, after a recorded one replays.
  const scope = await launchScope(context.runtime, target.worktree).catch(() => null)
  if (!scope || scope.connectionId) {
    return
  }
  const missing = await missingFolderMessage(scope.path, context.signal)
  if (missing === null) {
    return
  }
  if (params.operationId) {
    // After a restart the record can still be opening, and what ran before replays its answer.
    await context.runtime.parts.host.openAgentSessionRecordStore()
    if (isRecordedOperation(params, context)) {
      return
    }
  }
  throw new OrchestrationError('runtime_error', `${missing} No effects were applied.`, {
    effectsApplied: false
  })
}

/** Null also for a disk that does not answer: the launch reports that itself, as before. */
async function missingFolderMessage(
  path: string,
  callerSignal: AbortSignal | undefined
): Promise<string | null> {
  const timeout = AbortSignal.timeout(FOLDER_CHECK_TIMEOUT_MS)
  const signal = callerSignal ? AbortSignal.any([callerSignal, timeout]) : timeout
  try {
    await validateWorkingDirectoryAsync(path, { signal })
    return null
  } catch (error) {
    return error instanceof Error && isMissingWorkingDirectoryError(error) ? error.message : null
  }
}
