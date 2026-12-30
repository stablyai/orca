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
  if (target.kind !== 'existing' || !context.orchestrationCompatibilityEvidence) {
    return
  }
  // What ran before replays its answer, even if its workspace is gone since.
  if (params.operationId) {
    // After a restart the record can still be opening.
    await context.runtime.parts.host.openAgentSessionRecordStore()
    if (isRecordedOperation(params, context)) {
      return
    }
  }
  const scope = await launchScope(context.runtime, target.worktree)
  const missing = scope.connectionId ? null : await missingFolderMessage(scope.path)
  if (missing !== null) {
    throw new OrchestrationError('runtime_error', `${missing} No effects were applied.`, {
      effectsApplied: false
    })
  }
}

/** Null also for a disk that does not answer: the launch reports that itself, as before. */
async function missingFolderMessage(path: string): Promise<string | null> {
  try {
    const signal = AbortSignal.timeout(FOLDER_CHECK_TIMEOUT_MS)
    await validateWorkingDirectoryAsync(path, { signal })
    return null
  } catch (error) {
    return error instanceof Error && isMissingWorkingDirectoryError(error) ? error.message : null
  }
}
