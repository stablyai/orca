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
  const scope = await launchScope(context.runtime, target.worktree)
  if (scope.connectionId) {
    return
  }
  const timeout = AbortSignal.timeout(FOLDER_CHECK_TIMEOUT_MS)
  const signal = context.signal ? AbortSignal.any([context.signal, timeout]) : timeout
  await validateWorkingDirectoryAsync(scope.path, { signal }).catch((error: unknown) => {
    // Any other failure, a stalled disk included, is the launch's own to report.
    if (error instanceof Error && isMissingWorkingDirectoryError(error)) {
      throw new OrchestrationError('runtime_error', `${error.message} No effects were applied.`, {
        effectsApplied: false
      })
    }
  })
}
