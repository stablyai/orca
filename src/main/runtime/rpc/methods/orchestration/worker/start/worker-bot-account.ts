import type { OrchestrationPartyIdentity } from '#shared/orchestration/mailbox/orchestration-party-identity'
import type { OrcaRuntimeService } from '../../../../../orca-runtime'
import type { OrchestrationEntryCaller } from '../../../../../orchestration/addressing/orchestration-caller-identity'
import { OrchestrationError } from '../../../../../orchestration/orchestration-error'
import type { BotSessionStarter } from '../../../../../../bots/accounts/bot-session-accounts'
import { BotAccountError } from '../../../../../../bots/accounts/bot-account-error'
import { readAgentSessionRecordStore } from '../../../../../orchestration/addressing/session-lineage/structured-session-lineage'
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
    place: 'terminal' | 'server' | { chat: string }
    /** A follow-up may already have closed its last worker's leftover shell. */
    isFollowUp?: boolean
  }
): void {
  try {
    const starter = starterOf(runtime, worker.from, worker.callerSession)
    const { place } = worker
    const accounts = runtime.parts.chatHost.botSessionAccounts
    if (starter && typeof place === 'string') {
      accounts.assertStartable(worker.agent, starter, place)
    } else if (starter && typeof place === 'object') {
      const chat = readAgentSessionRecordStore()?.getRecord(place.chat)
      if (chat) {
        accounts.assertTakesWork(chat, starter)
      }
    }
  } catch (error) {
    throw error instanceof BotAccountError
      ? worker.isFollowUp
        ? new OrchestrationError('invalid_argument', `${error.message} No worker was started.`)
        : new OrchestrationError('invalid_argument', `${error.message} No effects were applied.`, {
            effectsApplied: false
          })
      : error
  }
}

/** The same for a worker on this computer: one handed to an open terminal or chat, or a new one in
 *  a terminal. A new chat is held to the account when it launches. */
export function assertLocalWorkerKeepsBotAccount(
  runtime: OrcaRuntimeService,
  worker: {
    terminal: OrchestrationPartyIdentity | '' | undefined
    chat: string | null
    agent: string | undefined
    mode: string
    followUp: { reopensTerminal?: unknown } | undefined
    from: string | undefined
    callerSession: OrchestrationEntryCaller | undefined
  }
): void {
  const { terminal, chat, agent, mode, followUp, from, callerSession } = worker
  if (terminal || (agent && (followUp?.reopensTerminal || mode === 'terminal'))) {
    assertWorkerKeepsBotAccount(runtime, {
      agent: terminal
        ? runtime.parts.mail.orchestrationSenderNames.liveAgentOf(terminal)
        : (agent ?? null),
      from,
      callerSession,
      place: chat ? { chat } : 'terminal',
      isFollowUp: followUp !== undefined
    })
  }
}
