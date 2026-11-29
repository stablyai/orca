import type { StructuredAgentSessionMutationContext } from '../operations/structured-agent-session-mutation-context'
import type { StructuredAgentSessionClientDelivery } from '../publication/subscribers/structured-agent-session-client-delivery'
import type { StructuredAgentSessionHost } from '../host/structured-agent-session-host'
import { StructuredAgentSessionUsageLimitContinue } from './structured-agent-session-usage-limit-continue'
import {
  readSavedUsageLimitCut,
  type HostUsageLimitCut
} from './structured-agent-session-usage-limit-chain'
import {
  isUsageLimitChatOpen,
  type OpenUsageLimitChats
} from './structured-agent-session-usage-limit-disposition'
import type { AgentSessionStatusSummary } from '../../../../shared/agent-session/agent-session-wire'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { clearSuccessor } from '../../../runtime/agent-session/records/agent-session-sender-identity-revision'

export function start(
  context: StructuredAgentSessionMutationContext,
  host: Pick<StructuredAgentSessionHost, 'send'>,
  delivery: Pick<StructuredAgentSessionClientDelivery, 'publishStatus' | 'readUsageLimitCut'>
): StructuredAgentSessionUsageLimitContinue {
  const limit = new StructuredAgentSessionUsageLimitContinue({
    host: context.deps,
    sessions: context.sessions,
    readLoadedCut: delivery.readUsageLimitCut,
    readSavedCut: (id) => readSavedUsageLimitCut(context.deps.journalDatabase, id),
    serialize: context.serialize,
    send: (params) => host.send({ callerKey: 'trusted-local:usage-limit-continue' }, params),
    publish: delivery.publishStatus,
    now: context.now
  })
  limit.start()
  return limit
}

/** A reopened chat re-reads its cut from the loaded journal. */
export function opened(
  limit: Pick<StructuredAgentSessionUsageLimitContinue, 'forget'> | undefined,
  queued: { onOpened: (id: string) => void },
  id: string
): void {
  limit?.forget(id)
  queued.onOpened(id)
}

/** What the status feed says of a cut: a republish of a chat that isn't open (a bot's replaced Home
 *  Chat, loaded again to move its queue) carries no usage-limit stop; reopened, it says its state. */
export function published(
  host: { deps: { store: OpenChat } } & {
    usageLimitContinue?: Pick<StructuredAgentSessionUsageLimitContinue, 'readState'>
  },
  id: string,
  cut: HostUsageLimitCut | null
): AgentSessionStatusSummary['usageLimitContinue'] {
  return cut && isUsageLimitChatOpen(host.deps.store, id)
    ? host.usageLimitContinue?.readState(id, cut)
    : undefined
}

/** A chat's usage limit as its agent reported it: `limitedAccount` set when it moved to an account
 *  itself out of quota. */
export type ChatUsageLimit = { agent: string; resetsAt: number; limitedAccount?: string }

type OpenChat = Pick<OpenUsageLimitChats, 'isSessionTabVisible' | 'isSessionInBackground'>

/** All usageLimitOf reads of the host. */
export type UsageLimitHost = {
  deps: {
    store: OpenChat & {
      getRecord(id: string): Pick<AgentSessionRecord, 'provider' | 'conversationCommand'> | null
    }
  }
  hasSession(id: string): boolean
  readStatusSummary(
    id: string
  ): Pick<AgentSessionStatusSummary, 'agent' | 'usageLimitContinue'> | undefined
  usageLimitContinue?: Pick<
    StructuredAgentSessionUsageLimitContinue,
    'readState' | 'peekCold' | 'heldWhereHit'
  >
}

/**
 * A chat's usage limit while it still holds where the chat would run now, with no I/O: a loaded
 * chat's as published, an unloaded one's as the sweep last read its journal (its published summary
 * is gone once an idle close drops a tabless chat, and stale for one with a tab). Only a cut the
 * sweep has attributed to the account it hit counts, so nothing is said before that, after a move to
 * another account or a relaunch, or while the account selection changed since; nor once Orca would
 * continue before the reported reset; nor for a chat a /clear continued in another session, which
 * no longer runs there (its successor is not looked for).
 */
export function usageLimitOf(host: UsageLimitHost, id: string): ChatUsageLimit | null {
  const scheduler = host.usageLimitContinue
  const record = host.deps.store.getRecord(id)
  // No record: the sweep's attribution never holds either.
  if (!scheduler || !record || clearSuccessor(record) !== null) {
    return null
  }
  let agent: string | undefined
  let cut: AgentSessionStatusSummary['usageLimitContinue']
  if (host.hasSession(id)) {
    const summary = host.readStatusSummary(id)
    agent = summary?.agent
    cut = summary?.usageLimitContinue
  } else {
    const cold = scheduler.peekCold(id)
    agent = cold ? record.provider : undefined
    cut = agent ? published(host, id, cold) : undefined
  }
  if (
    !agent ||
    !cut ||
    (cut.continueAt !== undefined && cut.continueAt < cut.resetsAt) ||
    !scheduler.heldWhereHit(id, cut)
  ) {
    return null
  }
  const { resetsAt, limitedAccount } = cut
  return limitedAccount === undefined ? { agent, resetsAt } : { agent, resetsAt, limitedAccount }
}
