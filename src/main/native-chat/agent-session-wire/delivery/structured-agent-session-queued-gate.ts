import type { JournalCurrentWorkAuthority } from '../../agent-session-journal/status/journal-observer-read'
import type { StructuredAgentSessionProviderChild } from '../host/structured-agent-session-host-types'
import type { StructuredAgentSessionAdapter } from '../providers/structured-agent-session-adapter'
import { structuredAgentSessionChildAcceptsInput } from './structured-agent-session-input-readiness'
import { codexTurnOptionsDiffer } from '../options/structured-agent-session-message-options'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { queuedCardTurnOptions } from '../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import type { QueuedMessageRow } from '../../agent-session-journal/queued-messages/queued-message-table'
import {
  pausesAtUsageLimit,
  type DerivedQueuePause
} from '../../agent-session-journal/queued-messages/queued-message-pause'
import { visibleResumableQueuePause } from '../../agent-session-journal/queued-messages/queued-message-pause-visible'
import type { SqlAgentSessionJournal as AgentSessionJournal } from '../../agent-session-journal/store/journal-sql-store'
import type { StructuredAgentSessionObservedWork } from '../observations/structured-agent-session-observed-work'
import { structuredAgentSessionSendBlock } from '../operations/structured-agent-session-send-preparation'
import type { StructuredAgentSessionMutationContext } from '../operations/structured-agent-session-mutation-context'
import type { AgentSessionStatusSummary } from '#shared/agent-session/agent-session-wire'
import type { AgentSessionTurnContext } from '../operations/structured-agent-session-turns'
import { activeUsageLimitCut } from '../recovery/structured-agent-session-usage-limit-disposition'
import type { HostUsageLimitCut } from '../recovery/structured-agent-session-usage-limit-chain'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import { refuseUnclassified } from '#shared/agent-session/failures/agent-session-wire-refusals'
import {
  usageLimitContinueAtForCut,
  usageLimitContinueResetForCut
} from '#shared/native-chat/transcript/continuation/native-chat-usage-limit-auto-continue'

const ACCOUNT_LOOKUP_TIMEOUT_MS = 2_000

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

/** The limit a press must respect, read before anything else it decides on: behind an unanswered
 *  message its account is looked up first, which can take a while. */
export async function readPressUsageLimit(
  context: Pick<StructuredAgentSessionMutationContext, 'usageLimit'>,
  { sessionId, journal }: Pick<AgentSessionTurnContext, 'sessionId' | 'journal'>
) {
  const limit = await journal.reads.standingUsageLimitCut()
  if (!limit.cut || !limit.unanswered) {
    return limit
  }
  const lookup = context.usageLimit?.lookUpAccount?.(sessionId, limit.cut)
  await withTimeout(Promise.resolve(lookup), ACCOUNT_LOOKUP_TIMEOUT_MS, undefined)
  return journal.reads.standingUsageLimitCut()
}

/** Send, Send all and Resume would only fail into a usage limit until its card offers Continue: at
 *  the reset, later while the account still shows spent, or when a switched account frees the chat.
 *  An unknown reset refuses nothing, and neither does the limit of a provider the chat has left. */
export function usageLimitRefusal(
  context: Pick<StructuredAgentSessionMutationContext, 'now' | 'usageLimit'> & {
    readStatusSummary: (
      sessionId: string
    ) => Pick<AgentSessionStatusSummary, 'usageLimitContinue'> | undefined
  },
  ctx: Pick<AgentSessionTurnContext, 'sessionId' | 'journal'>,
  record: AgentSessionRecord | null,
  { cut, unanswered }: Awaited<ReturnType<typeof readPressUsageLimit>>
) {
  const limited = activeUsageLimitCut(record, cut)
  // The status and the sweep drop the limit while a message is unanswered.
  const published = unanswered
    ? context.usageLimit?.read(ctx.sessionId, limited)
    : context.readStatusSummary(ctx.sessionId)?.usageLimitContinue
  const resetsAt = usageLimitContinueResetForCut(published, limited)
  if (!limited || resetsAt === undefined) {
    return null
  }
  const until =
    usageLimitContinueAtForCut(published, { turnItemId: limited.turnItemId, resetsAt }) ?? resetsAt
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

/** The cut behind a queue's usage-limit pause, read only when cards wait behind one. */
export async function queuePauseUsageLimitCut(
  journal: AgentSessionJournal,
  pauses: readonly DerivedQueuePause[],
  cards: readonly QueuedMessageRow[]
): Promise<HostUsageLimitCut | null> {
  return cards.length > 0 && pausesAtUsageLimit(pauses) ? journal.reads.usageLimitCut() : null
}

/** The resumable pause clients see. They show a usage limit as its own wait, not a pause; a
 *  person's Stop still shows over it. */
export function visibleQueuePauseOverUsageLimit(
  cut: HostUsageLimitCut | null,
  pauses: readonly DerivedQueuePause[],
  cards: readonly QueuedMessageRow[],
  record: AgentSessionRecord | null
): DerivedQueuePause | null {
  return visibleResumableQueuePause(
    activeUsageLimitCut(record, cut) ? pauses.filter((pause) => !pause.usageLimit) : pauses,
    cards
  )
}

export function canSteerStructuredQueuedMessage(
  input: {
    record: AgentSessionRecord | null
    work: Pick<StructuredAgentSessionObservedWork, 'activeTurnId' | 'activeTurn'> | null
    child: StructuredAgentSessionProviderChild | null | undefined
    stopping: boolean
    adapter: StructuredAgentSessionAdapter
  },
  card: QueuedMessageRow,
  effectiveOptions = queuedCardTurnOptions(card, undefined, input.record ?? undefined)
): boolean {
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
