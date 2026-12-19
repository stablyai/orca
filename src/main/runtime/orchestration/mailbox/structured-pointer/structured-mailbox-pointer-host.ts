import { structuredAgentSessionSendBlock } from '../../../../native-chat/agent-session-wire/operations/structured-agent-session-send-preparation'
import { mailStartBlock, wakeStructuredMailQueue } from './restored-mail-admission'
import type {
  ChatMailAdmitFacts,
  UsageLimitContinueOff
} from '../delivery-hold/mailbox-delivery-hold'
/** Adapt host reads/sends for the pure structured-pointer policy; do not decide delivery here. */

import '../../../../native-chat/agent-session-wire/operations/structured-agent-session-mutation-admission'
import { AGENT_SESSION_NOT_ATTACHED } from '../../../../native-chat/agent-session-wire/operations/structured-agent-session-mutation-refusals'
import { getStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type {
  StructuredMailboxPointerHost,
  StructuredMailOwner
} from './structured-mailbox-pointer-host-contract'
import { structuredAgentSessionPayloadFingerprint } from '../../../../../shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import { mintAgentSessionOperationId } from './structured-pointer-operation-id'
import { failureHoldsMail } from '../../../../native-chat/agent-session-journal/queued-messages/queued-message-pause'
import { isUnsettledQueuedMessage } from '../../../../native-chat/agent-session-journal/queued-messages/queued-message-table'
import type { StructuredSessionGateFacts } from './structured-session-pointer-delivery'
import {
  sendAgentTurn,
  type StructuredSessionTurnOutcome
} from '../../turn-delivery/send-agent-turn'
import { startRefusalIsFinal } from '../../../../../shared/agent-session/requests/structured-agent-session-dispatch-rejection'
import { subscribeForRedrive } from './structured-session-journal-redrive'
import { observeMailSend, waitingMailCard } from './structured-mail-card-reads'
import type { JournalPublication } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-conversations'
import { readAgentJournalTurn } from '../../../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import { isAgentSessionContextClear } from '../../../../../shared/agent-session/conversation-context/agent-session-context-clear'
import { mailJoinsStructuredTurn } from '../../../../native-chat/agent-session-wire/delivery/structured-agent-session-queued-wiring'

/** Names the dispatch a nudge belongs to on the operation row it writes. */
export const structuredPointerCallerKey = (id: string) => `trusted-local:orchestration:${id}`

/** Scope direct mail by session; preserve existing Dispatch key shape so in-flight nudges still replay. */
export const structuredSessionPointerCallerKey = (sessionId: string): string =>
  `trusted-local:orchestration:session:${sessionId}`

/** Current-work selects the live turn and actionable prompts in one reader snapshot. */
export async function readStructuredSessionGateFacts(
  sessionId: string
): Promise<StructuredSessionGateFacts | null> {
  try {
    const work = await getStructuredAgentSessionHost()?.currentWorkAtRest(sessionId)
    return work
      ? { turnRunning: work.activeTurnId() !== null, awaitingHuman: work.hasActionablePrompt() }
      : null
  } catch (error) {
    // Not attached is a retain reason, not a failure; anything else is still unreadable.
    if ((error as Error)?.message !== AGENT_SESSION_NOT_ATTACHED.code) {
      console.warn('[orchestration] structured journal unreadable', sessionId, error)
    }
    return null
  }
}

/** The pointer and queue admission read the same current-work owner without sending. */
export async function readStructuredMailAdmitFacts(
  sessionId: string
): Promise<ChatMailAdmitFacts | null> {
  const host = getStructuredAgentSessionHost()
  if (!host) {
    return { attached: false }
  }
  let work
  try {
    work = await host.currentWorkAtRest(sessionId)
  } catch (error) {
    return (error as Error)?.message === AGENT_SESSION_NOT_ATTACHED.code
      ? { attached: false }
      : null
  }
  const block = structuredAgentSessionSendBlock(host.deps.store.getRecord(sessionId))
  const failedTurn = work?.activeTurnId() ? null : await readFailedTurnHold(host, sessionId)
  return {
    attached: true,
    fenced: (host.deps.store.getConversation(sessionId)?.currentFence ?? null) !== null,
    refusal: block ? block.refusal.message : null,
    behindPrompt: work?.hasActionablePrompt() === true,
    ...(work ? { turnRunning: work.activeTurnId() !== null } : {}),
    ...(failedTurn ? { failedTurn } : {})
  }
}

/** Send admission queues agent mail behind a usage-limited last turn; say whether Orca will lift it. */
async function readFailedTurnHold(
  host: NonNullable<ReturnType<typeof getStructuredAgentSessionHost>>,
  sessionId: string
): Promise<NonNullable<Extract<ChatMailAdmitFacts, { attached: true }>['failedTurn']> | null> {
  try {
    const { journal } = await host.conversation(sessionId)
    if (!(await journal.queuedMessages.pauses()).some(failureHoldsMail)) {
      return null
    }
    const cut = await journal.reads.usageLimitCut()
    if (!cut) {
      return {}
    }
    const state = host.usageLimitContinue.readState(sessionId, cut)
    if (!state) {
      return { usageLimit: { state: 'none' } }
    }
    return state.state === 'off'
      ? { usageLimit: { ...state, off: usageLimitContinueOff(host, sessionId) } }
      : { usageLimit: state }
  } catch {
    // An unreadable journal proves nothing about a failure.
    return null
  }
}

/** Why the host publishes `off`: only the setting means a person must continue the chat. */
function usageLimitContinueOff(
  host: NonNullable<ReturnType<typeof getStructuredAgentSessionHost>>,
  sessionId: string
): UsageLimitContinueOff {
  const continues = host.deps.usageLimitAutoContinue
  if (continues?.isEnabled() !== true) {
    return 'setting'
  }
  const workspaceId = host.deps.store.getRecord(sessionId)?.location.workspaceId
  return workspaceId !== undefined && continues.isWorkspaceAsleep(workspaceId) ? 'asleep' : 'other'
}

/** Whether a session's admit facts allow starting or joining a turn cleanly. */
const readyAdmit = (a: ChatMailAdmitFacts | null, turnRunning: boolean): boolean =>
  a?.attached === true &&
  a.turnRunning === turnRunning &&
  a.fenced &&
  a.refusal === null &&
  !a.behindPrompt &&
  a.failedTurn === undefined

export function createStructuredMailboxPointerHost(
  owner?: StructuredMailOwner
): StructuredMailboxPointerHost {
  return {
    narrowBatch: owner?.narrowBatch,
    mailHeld: owner?.mailHeld,
    agentReady(sessionId) {
      const host = getStructuredAgentSessionHost()
      return !!host && host.agentRunning(sessionId) && !host.reads.agentStarting(sessionId)
    },
    chatGone(sessionId) {
      const host = getStructuredAgentSessionHost()
      return (
        !!host &&
        !host.agentRunning(sessionId) &&
        mailStartBlock(host, sessionId) === 'launchFolderMissing'
      )
    },
    async observeMail(attempt) {
      const host = getStructuredAgentSessionHost()
      try {
        if (host) {
          return await host.mailObservation(attempt)
        }
      } catch {
        // An unreadable source never proves acceptance or a person's deletion.
      }
      return { epoch: '', state: { kind: 'unreadable' }, body: null, withdrawal: 'unknown' }
    },
    observe: observeMailSend,
    wakeQueue: (sessionId, mailboxHandle) =>
      wakeStructuredMailQueue(getStructuredAgentSessionHost(), sessionId, mailboxHandle),
    waitingCard: waitingMailCard,

    async withdraw(sessionId, operationId) {
      const host = getStructuredAgentSessionHost()
      if (!host) {
        return { kind: 'unreadable' }
      }
      const fence = host.deps.store.getConversation(sessionId)?.currentFence
      if (fence === undefined) {
        return { kind: 'unreadable' }
      }
      // A dispatched or withdrawn card's delete only writes a no-op receipt. A missing card may
      // still be admitting in the session lane, so its delete stays queued behind it.
      try {
        const { journal } = await host.conversation(sessionId)
        const card = await journal.queuedMessages.get(operationId)
        if (card && !isUnsettledQueuedMessage(card)) {
          return await observeMailSend(sessionId, operationId)
        }
      } catch {
        return { kind: 'unreadable' }
      }
      const fields = { messageId: operationId }
      const result = await host
        .queuedMessageDelete(
          { callerKey: structuredSessionPointerCallerKey(sessionId) },
          {
            envelope: {
              sessionId,
              clientOperationId: mintAgentSessionOperationId(Date.now()),
              expectedRuntimeFence: fence,
              payloadFingerprint: structuredAgentSessionPayloadFingerprint({
                method: 'agentSession.queuedMessageDelete',
                sessionId,
                fields
              })
            },
            ...fields
          }
        )
        .catch(() => null)
      if (!result?.ok) {
        return { kind: 'unreadable' }
      }
      // A no-op may have lost to handoff; only the host's send answer can settle that attempt.
      return result.value.deleted ? { kind: 'withdrawn' } : observeMailSend(sessionId, operationId)
    },

    watchJournal(sessionId, onActivity) {
      const host = getStructuredAgentSessionHost()
      let source: object | null = null
      // Only what mail waits on: a card handed over, deleted or edited (each moves the queue's
      // revision without adding a card, so a new card, the lane's own included, changes nothing),
      // handoffs settling, an accepted turn, a /clear, a new item. A streamed token changes none.
      const relevant = (publication: JournalPublication) => {
        const replaced = publication.source !== source
        source = publication.source
        const commit = publication.commit
        if (!commit) {
          return replaced && source !== null
        }
        const cards = commit.publication?.cards ?? []
        const inserted = new Set(commit.publication?.insertedCardIds)
        const changedInput =
          commit.inputChanged &&
          (cards.length === 0 || cards.some((card) => !inserted.has(card.messageId)))
        return (
          replaced ||
          changedInput ||
          commit.publication?.items.some(
            (item) => readAgentJournalTurn(item.body) || isAgentSessionContextClear(item.body)
          ) === true ||
          commit.items.some((item) => item.deleted) ||
          (commit.publication?.insertedItemIds?.length ?? 0) > 0
        )
      }
      return host ? subscribeForRedrive(host, sessionId, onActivity, relevant) : () => {}
    },

    // A send would start a turn now: nothing running, and nothing that would hold the card queued.
    idle: async (sessionId) => readyAdmit(await readStructuredMailAdmitFacts(sessionId), false),

    async canJoinTurn(sessionId) {
      const host = getStructuredAgentSessionHost()
      return (
        !!host &&
        mailJoinsStructuredTurn(host.deps, sessionId) &&
        readyAdmit(await readStructuredMailAdmitFacts(sessionId).catch(() => null), true)
      )
    },
    currentFence: (sessionId) =>
      getStructuredAgentSessionHost()?.deps.store.getConversation(sessionId)?.currentFence ?? null,

    async send(input) {
      const host = getStructuredAgentSessionHost()
      if (!host) {
        return { kind: 'unattached' }
      }
      const { sessionId, mailboxHandle, passiveOnly } = input
      let outcome: StructuredSessionTurnOutcome
      try {
        outcome = await sendAgentTurn({
          kind: 'structured-session',
          host,
          sessionId,
          callerKey: input.dispatchId
            ? structuredPointerCallerKey(input.dispatchId)
            : structuredSessionPointerCallerKey(sessionId),
          turn: {
            body: input.body,
            // A person's message: queued behind running work or a question, one handed over per turn.
            delivery: 'queue',
            operationId: input.operationId,
            expectedRuntimeFence: input.expectedRuntimeFence,
            beforeRun: async () => {
              const running = host.agentRunning(sessionId) && !host.reads.agentStarting(sessionId)
              if (passiveOnly) {
                const work =
                  running && mailJoinsStructuredTurn(host.deps, sessionId)
                    ? await host.currentWork(sessionId).catch(() => null)
                    : null
                if (!work?.activeTurnId() || work.hasActionablePrompt()) {
                  throw new StructuredMailNoRunningAgentError(true)
                }
              }
              const block = running ? null : mailStartBlock(host, sessionId, mailboxHandle)
              if (block) {
                throw new StructuredMailNoRunningAgentError(block === 'launchFolderMissing')
              }
              if (!input.stillOwed()) {
                throw new StructuredMailObsoleteError()
              }
              owner?.beforeSend(input)
            },
            ...(input.admitted ? { admitted: input.admitted } : {})
          }
        })
      } catch (error) {
        if (error instanceof StructuredMailObsoleteError) {
          return { kind: 'obsolete' }
        }
        if (error instanceof StructuredMailNoRunningAgentError) {
          return error.final ? { kind: 'refused', final: true } : { kind: 'refused' }
        }
        throw error
      }
      switch (outcome.kind) {
        case 'refused':
          return outcome.refusal.code === AGENT_SESSION_NOT_ATTACHED.code
            ? { kind: 'unattached' }
            : startRefusalIsFinal(outcome.refusal)
              ? { kind: 'refused', final: true }
              : { kind: 'refused' }
        case 'queued':
          return { kind: 'queued' }
        case 'sent':
          return { kind: 'sent', state: outcome.submission?.dispatchState ?? 'unknown' }
      }
    }
  }
}

class StructuredMailObsoleteError extends Error {}
class StructuredMailNoRunningAgentError extends Error {
  constructor(readonly final: boolean) {
    super()
  }
}
