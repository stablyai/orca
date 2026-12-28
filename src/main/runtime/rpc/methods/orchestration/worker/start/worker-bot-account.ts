import type { OrcaRuntimeService } from '../../../../../orca-runtime'
import type { OrchestrationEntryCaller } from '../../../../../orchestration/addressing/orchestration-caller-identity'
import { OrchestrationError } from '../../../../../orchestration/orchestration-error'
import type { BotSessionStarter } from '../../../../../../bots/accounts/bot-session-accounts'
import { BotAccountError } from '../../../../../../bots/accounts/bot-account-error'
import { resolveDispatchCreator } from '../../runs/dispatch-creator'

function starterOf(
  runtime: OrcaRuntimeService,
  from: string | undefined,
  callerSession: OrchestrationEntryCaller | undefined
): BotSessionStarter | null {
  const creator = resolveDispatchCreator(runtime, from, callerSession)
  if (creator.kind === 'system') {
    return null
  }
  if (creator.orcaSessionId) {
    return { sessionId: creator.orcaSessionId }
  }
  const dispatch =
    creator.kind === 'terminal' &&
    runtime.parts.orchestration
      .getOrchestrationDb()
      .dispatchLookup.getActiveDispatchForTerminal(creator.handle, creator.paneKey)
  return dispatch ? { dispatchId: dispatch.id } : null
}

/** Refuses, before anything is created, a worker that couldn't run on its bot's own account. */
export function assertWorkerKeepsBotAccount(
  runtime: OrcaRuntimeService,
  worker: {
    agent: string | null
    from: string | undefined
    callerSession: OrchestrationEntryCaller | undefined
    place: 'terminal' | 'server'
  }
): void {
  try {
    const starter = starterOf(runtime, worker.from, worker.callerSession)
    if (starter) {
      runtime.parts.chatHost.botSessionAccounts.assertStartable(worker.agent, starter, worker.place)
    }
  } catch (error) {
    throw error instanceof BotAccountError
      ? new OrchestrationError('invalid_argument', `${error.message} No effects were applied.`, {
          effectsApplied: false
        })
      : error
  }
}
