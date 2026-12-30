import type { AgentLaunchParams } from '#shared/rpc-contract/agent-launch/agent-launch-params'
import {
  isMissingWorkingDirectoryError,
  validateWorkingDirectoryAsync
} from '../../../../providers/working-directory/validation'
import { OrchestrationError } from '../../../orchestration/orchestration-error'
import type { RpcContext } from '../../core'
import { launchScope } from '../workspaces/agent-start-stopped-distro'
import { isRecordedOperation } from './agent-launch-tab-publication'

/** A chat says itself that its folder is gone, but an agent that hands work over with a command
 *  never opens that chat: it takes the stored prompt for a started one. */
export async function refuseCommandLaunchInMissingFolder(
  params: AgentLaunchParams,
  context: RpcContext
): Promise<void> {
  const { target } = params
  if (
    target.kind !== 'existing' ||
    !context.orchestrationCompatibilityEvidence ||
    isRecordedOperation(params, context)
  ) {
    return
  }
  const scope = await launchScope(context.runtime, target.worktree)
  if (scope.connectionId) {
    return
  }
  await validateWorkingDirectoryAsync(scope.path).catch((error: unknown) => {
    // Any other failure to read the folder is the launch's own to report.
    if (error instanceof Error && isMissingWorkingDirectoryError(error)) {
      throw new OrchestrationError('runtime_error', `${error.message} No effects were applied.`, {
        effectsApplied: false
      })
    }
  })
}
