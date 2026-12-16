import type { JournalCurrentWorkAuthority } from '../../agent-session-journal/journal-observer-read'
import type { StructuredAgentSessionProviderChild } from '../host/structured-agent-session-host-types'
import type { StructuredAgentSessionAdapter } from '../providers/structured-agent-session-adapter'
import { structuredAgentSessionChildAcceptsInput } from './structured-agent-session-input-readiness'
import { codexTurnOptionsDiffer } from '../options/structured-agent-session-message-options'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { SqlAgentSessionJournal as AgentSessionJournal } from '../../agent-session-journal/journal-sql-store'
import { queuedCardTurnOptions } from '../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import type { QueuedMessageRow } from '../../agent-session-journal/queued-messages/queued-message-table'
import {
  failureHoldsMail,
  visibleResumableQueuePause,
  type DerivedQueuePause
} from '../../agent-session-journal/queued-messages/queued-message-pause'
import type { StructuredAgentSessionObservedWork } from '../observations/structured-agent-session-observed-work'
import { structuredAgentSessionSendBlock } from '../operations/structured-agent-session-send-preparation'
import type { StructuredAgentSessionMutationContext } from '../operations/structured-agent-session-mutation-context'
import type { AgentSessionStatusSummary } from '../../../../shared/agent-session/agent-session-wire'
import type { AgentSessionTurnContext } from '../operations/structured-agent-session-turns'
import { refuseUnclassified } from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import {
  usageLimitContinueAtForCut,
  usageLimitContinueResetForCut,
  usageLimitLimitedAccountForCut
} from '../../../../shared/native-chat/transcript/continuation/native-chat-usage-limit-auto-continue'

/** Host-local gate shared by admission, drain and Send-now; automatic mail steering and Send-now may join active work. */
export type StructuredQueueHold = 'blocked' | 'working' | 'prompt'

/** Ended-generation leftovers must not hold the queue. */
export type StructuredQueueGateInput = {
  authority: JournalCurrentWorkAuthority
  record: AgentSessionRecord | null
  work: Pick<
    StructuredAgentSessionObservedWork,
    'working' | 'hasActionablePrompt' | 'actionablePrompts' | 'activeTurnId'
  >
}

export function structuredQueueHold(
  input: Pick<StructuredQueueGateInput, 'record' | 'work'>
): StructuredQueueHold | null {
  if (!input.record || structuredAgentSessionSendBlock(input.record)) {
    return 'blocked'
  }
  // Prompts outrank working because Send-now cannot override them.
  if (input.work.hasActionablePrompt()) {
    return 'prompt'
  }
  return input.work.working() ? 'working' : null
}

/** Send, Send all and Resume would only fail into a usage limit until its card offers Continue: at
 *  the reset, or when a switched account frees the chat. An unknown reset refuses nothing. */
export async function usageLimitRefusal(
  context: Pick<StructuredAgentSessionMutationContext, 'now'> & {
    readStatusSummary: (
      sessionId: string
    ) => Pick<AgentSessionStatusSummary, 'usageLimitContinue'> | undefined
  },
  ctx: Pick<AgentSessionTurnContext, 'sessionId' | 'journal'>
) {
  const limited = await ctx.journal.reads.usageLimitCut()
  const published = context.readStatusSummary(ctx.sessionId)?.usageLimitContinue
  const resetsAt = usageLimitContinueResetForCut(published, limited)
  if (!limited || resetsAt === undefined) {
    return null
  }
  const cut = { turnItemId: limited.turnItemId, resetsAt }
  const continueAt = usageLimitContinueAtForCut(published, cut) ?? resetsAt
  const until =
    usageLimitLimitedAccountForCut(published, cut) === undefined
      ? Math.min(resetsAt, continueAt)
      : continueAt
  return context.now() < until
    ? {
        ok: false as const,
        refusal: refuseUnclassified(
          'agent_session_operation_invalid',
          'This chat is at its usage limit.'
        )
      }
    : null
}

/** The resumable pause clients see. They show a usage limit as its own wait, not a pause; a
 *  person's Stop still shows over it. */
export async function visibleQueuePauseOverUsageLimit(
  journal: AgentSessionJournal,
  pauses: readonly DerivedQueuePause[],
  cards: readonly QueuedMessageRow[]
): Promise<DerivedQueuePause | null> {
  const limited =
    cards.length > 0 &&
    pauses.some(failureHoldsMail) &&
    (await journal.reads.usageLimitCut()) !== null
  return visibleResumableQueuePause(
    limited ? pauses.filter((pause) => !failureHoldsMail(pause)) : pauses,
    cards
  )
}

/** Publication uses the same SQL barriers and ordered selector as the writer claim. */
export async function nextStructuredQueuedMessage(
  input: StructuredQueueGateInput & {
    journal: AgentSessionJournal
    cards?: readonly QueuedMessageRow[]
    steer?: boolean
    canSteer?: (card: QueuedMessageRow) => boolean | Promise<boolean>
  }
): Promise<QueuedMessageRow | null> {
  const card = await input.journal.queuedMessages.eligibleInputCard(
    input.authority,
    input.steer === true,
    input.cards
  )
  return card && (input.work.activeTurnId() === null || (await input.canSteer?.(card)) === true)
    ? card
    : null
}

export function canSteerStructuredQueuedMessage(
  input: {
    record: AgentSessionRecord | null
    work: Pick<StructuredAgentSessionObservedWork, 'activeTurnId' | 'activeTurn'> | null
    child: StructuredAgentSessionProviderChild | null | undefined
    stopping: boolean
    adapter: StructuredAgentSessionAdapter
  },
  card: QueuedMessageRow
): boolean {
  const effectiveOptions = queuedCardTurnOptions(card, undefined, input.record ?? undefined)
  return Boolean(
    input.record &&
    input.work &&
    (!card.steerIntoTurnItemId ||
      card.steerIntoTurnItemId === input.work.activeTurn()?.item.itemId) &&
    input.child &&
    structuredAgentSessionChildAcceptsInput({ ...input, current: true }) &&
    !codexTurnOptionsDiffer(input.record, effectiveOptions, input.child, input.adapter)
  )
}
