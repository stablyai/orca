import { botOfHomeWorkspace } from '../../../../../../../../shared/bots/bot-homes'
import { ncaBotProjectWorkspace } from '../../../../../../../bots/nca-bot-project-workspace'
import { sessionCallerOf } from '../../../../../../orchestration/addressing/orchestration-caller-identity'
import { OrchestrationError } from '../../../../../../orchestration/orchestration-error'
import type { LocalWorkerStartRequest } from '../worker-start-input'

/** Only an implicit, fresh local placement can default to the authenticated bot's project. */
export function defaultNcaBotWorkspace({
  runtime,
  callerSession,
  params,
  followUp,
  helperCreator
}: LocalWorkerStartRequest): string | undefined {
  if (
    params.agent !== 'nca' ||
    params.worktree !== undefined ||
    params.terminal !== undefined ||
    params.on !== undefined ||
    params.retryOf ||
    params.crossStoreParent ||
    params.adoptTaskId ||
    params.repo !== undefined ||
    params.name !== undefined ||
    params.baseBranch !== undefined ||
    params.setup !== undefined ||
    followUp ||
    helperCreator
  ) {
    return undefined
  }
  const caller = sessionCallerOf(callerSession)
  if (!caller || !runtime.bots.enabled()) {
    return undefined
  }
  const bot = botOfHomeWorkspace(runtime.bots.list(), caller.workspaceId)
  if (bot?.agent !== 'nca') {
    return undefined
  }
  const selector = ncaBotProjectWorkspace(bot, runtime.requireStore())
  if (!selector) {
    throw new OrchestrationError(
      'invalid_argument',
      'Confirm the target project, then use --worktree id:<existing-worktree-id> from worktree list. This NCA bot has no unique local project workspace.',
      { effectsApplied: false }
    )
  }
  return selector
}
