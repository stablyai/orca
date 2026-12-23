import type {
  AgentJournalAnsweredTurnIdentity,
  AgentJournalNotAnswered
} from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalItemIdentity } from '../../../../shared/agent-session/journal/agent-session-journal-identity'
import type { AgentJournalDispatchRejection } from '../../../../shared/agent-session/failures/agent-session-failure-words'
import type { JournalLateDispatchInput } from '../../agent-session-journal/journal-store-contracts'
import type { StructuredAgentSessionMutationContext } from './structured-agent-session-mutation-context'
import { structuredAgentSessionConversationFence } from '../host/structured-agent-session-provider-child'
import { agentJournalSubmissionKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { isPromptCommand } from '../../../../shared/agent-session/lifecycle/stopping/agent-session-stopped-history'
import { settleRestartSelection } from '../delivery/structured-agent-session-input-readiness'
import { structuredAgentSessionUnrunContext } from './structured-agent-session-unrun-context'
import { whileStructuredAgentSessionHandingOver } from '../delivery/structured-agent-session-handing-over'

/** Never resend unknown outcomes. Explicit unrun proof requeues cards; direct sends retain refusal. */
export async function settleStructuredAgentSessionLateDispatch(
  context: StructuredAgentSessionMutationContext,
  input: {
    sessionId: string
    clientMessageId: string
  } & (
    | {
        providerIdentity: AgentJournalItemIdentity
        /** The running turn it joined, which another send opened. */
        answeredInTurn?: AgentJournalAnsweredTurnIdentity
        notAnswered?: AgentJournalNotAnswered
      }
    | ({
        state: 'rejected'
        answeredInTurn?: AgentJournalAnsweredTurnIdentity
        unrun?: true
      } & AgentJournalDispatchRejection)
    | { state: 'unknown'; reason: string }
  )
): Promise<void> {
  const session = context.sessions.get(input.sessionId)
  if (!session) {
    return
  }
  const fence = structuredAgentSessionConversationFence(context.deps.store, input.sessionId)
  // The chat's own child is being closed or the host is quitting, so words the agent never got
  // must wait as a card; a live Stop or a refused send keeps its existing outcome.
  const closingNormally =
    session.child?.close !== undefined &&
    (session.child.close.quit === true || session.child.close.cause === 'user-close')
  const settlement: JournalLateDispatchInput =
    'providerIdentity' in input
      ? {
          clientMessageId: input.clientMessageId,
          state: 'accepted',
          providerIdentity: input.providerIdentity,
          ...(input.answeredInTurn ? { answeredInTurn: input.answeredInTurn } : {}),
          ...(input.notAnswered ? { notAnswered: input.notAnswered } : {}),
          fence
        }
      : input.state === 'unknown'
        ? {
            clientMessageId: input.clientMessageId,
            state: 'unknown',
            reason: input.reason,
            fence,
            recovered: true
          }
        : {
            clientMessageId: input.clientMessageId,
            state: 'rejected',
            reason: input.reason,
            rejection: input.rejection,
            ...(input.unrun ? { unrun: true } : {}),
            ...(input.unrun && closingNormally ? { requeueUnrun: true as const } : {}),
            ...(input.answeredInTurn ? { answeredInTurn: input.answeredInTurn } : {}),
            fence
          }
  const takeBackContext =
    settlement.state === 'rejected' && settlement.unrun
      ? structuredAgentSessionUnrunContext(context, input.sessionId)
      : undefined
  try {
    // Use the journal queue: it drains before close, while host serialization may run after teardown.
    await whileStructuredAgentSessionHandingOver(
      session.journal,
      input.clientMessageId,
      async () => {
        // Earlier provider facts take their writer position before this receipt.
        context.sealEventSink(input.sessionId)
        const handover = await session.journal.settleLateDispatch(settlement)
        if (takeBackContext) {
          const send = await session.journal.reads.submission(input.clientMessageId)
          // A send withdrawn inside admission hasn't been handed over and still holds the lane.
          if (send?.dispatchState !== 'rejected' || send.handedOverAt === undefined) {
            return
          }
          await takeBackContext([input.clientMessageId])
        }
        // An unrun card goes back to its queue and keeps its check for the next delivery.
        if (
          settlement.state === 'accepted' ||
          (settlement.state === 'rejected' && !settlement.unrun)
        ) {
          settleRestartSelection(session, input.clientMessageId)
        }
        const record = context.deps.store.getRecord(input.sessionId)
        const switchFence = record?.providerSwitchedAtFence
        if (
          !handover ||
          !record?.providerHandoff ||
          (switchFence !== undefined && (handover.fence ?? fence) < switchFence)
        ) {
          return
        }
        // Only ordinary messages carry provider handoff text.
        const body = await session.journal.reads.itemBody(
          agentJournalSubmissionKey(input.clientMessageId)
        )
        if (body?.kind === 'message' && !body.command && !isPromptCommand(body)) {
          await context.deps.store.updateRecord(input.sessionId, {
            kind: 'clear-provider-handoff',
            expectedSwitchFence: record.providerSwitchedAtFence ?? null,
            now: context.now()
          })
        }
      }
    )
  } catch (error) {
    context.publishWorkChanged(input.sessionId)
    throw error
  }
}
