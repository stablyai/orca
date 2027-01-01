import type { OrchestrationPartyIdentity } from '#shared/orchestration/mailbox/orchestration-party-identity'
import type { OrcaRuntimeService } from '../../../../../orca-runtime'
import type { OrchestrationEntryCaller } from '../../../../../orchestration/addressing/orchestration-caller-identity'
import { OrchestrationError } from '../../../../../orchestration/orchestration-error'
import type { BotSessionStarter } from '../../../../../../bots/accounts/bot-session-accounts'
import { BotAccountError } from '../../../../../../bots/accounts/bot-account-error'
import { readAgentSessionRecordStore } from '../../../../../orchestration/addressing/session-lineage/structured-session-lineage'
import {
  resolveStructuredWorkerIdentity,
  structuredWorkerSession
} from '../../../../../orchestration/terminal-authority/structured-sessions/structured-worker-authority'
import type { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import type { WorkerFollowUp } from '../follow-up/worker-follow-up-placement'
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

/** The same for a Task handed to an agent that is already open. */
export function assertAssigneeKeepsBotAccount(
  runtime: OrcaRuntimeService,
  assignee: OrchestrationPartyIdentity,
  chat: string | null,
  from: string | undefined,
  callerSession: OrchestrationEntryCaller | undefined
): void {
  assertWorkerKeepsBotAccount(runtime, {
    agent: runtime.parts.mail.orchestrationSenderNames.liveAgentOf(assignee),
    from,
    callerSession,
    place: chat ? { chat } : 'terminal'
  })
}

/** Checked once, as a Task is about to be typed into a terminal: the bot's account may have been
 *  chosen while it waited. */
export function terminalTaskAccountCheck(
  runtime: OrcaRuntimeService,
  dispatchId: string,
  agent: () => string | null
): () => void {
  let checked = false
  return () => {
    if (!checked) {
      runtime.parts.chatHost.botSessionAccounts.assertStartable(agent(), { dispatchId }, 'terminal')
      checked = true
    }
  }
}

function reopenedChatSession(handle: string, db: OrchestrationDb): string | null {
  const identity = resolveStructuredWorkerIdentity(handle, db)
  const running = identity && structuredWorkerSession(identity)
  return running?.kind === 'here' ? running.sessionId : (identity?.sessionId ?? null)
}

/** The same for a worker on this computer: one handed to an open terminal or chat, a closed chat
 *  brought back, or a new one in a terminal. A new chat is held to the account when it launches. */
export function assertLocalWorkerKeepsBotAccount(
  runtime: OrcaRuntimeService,
  worker: {
    terminal: OrchestrationPartyIdentity | '' | undefined
    chat: string | null
    agent: string | undefined
    mode: string
    followUp: Pick<WorkerFollowUp, 'reopensTerminal' | 'reopensChat'> | undefined
    from: string | undefined
    callerSession: OrchestrationEntryCaller | undefined
  }
): void {
  const { terminal, agent, mode, followUp, from, callerSession } = worker
  const chat = followUp?.reopensChat
    ? reopenedChatSession(followUp.reopensChat, runtime.parts.orchestration.getOrchestrationDb())
    : worker.chat
  if (terminal || chat || (agent && (followUp?.reopensTerminal || mode === 'terminal'))) {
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
