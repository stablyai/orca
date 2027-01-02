import { acpSteerCardDisposition } from '../../agent-session-journal/journal-automatic-submission'
import type { JournalCurrentWorkAuthority } from '../../agent-session-journal/status/journal-observer-read'
import type { StructuredAgentSessionProviderChild } from '../host/structured-agent-session-host-types'
import type { StructuredAgentSessionAdapter } from '../providers/structured-agent-session-adapter'
import { structuredAgentSessionChildAcceptsInput } from './structured-agent-session-input-readiness'
import { codexTurnOptionsDiffer } from '../options/structured-agent-session-message-options'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import { queuedCardTurnOptions } from '#shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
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
import type { AgentSessionQueuedMessage } from '#shared/agent-session/requests/agent-session-queued-message-wire'
import type { AgentSessionStatusSummary } from '#shared/agent-session/agent-session-wire'
import type { AgentSessionTurnContext } from '../operations/structured-agent-session-turns'
import { activeUsageLimitCut } from '../recovery/structured-agent-session-usage-limit-disposition'
import type { HostUsageLimitCut } from '../recovery/structured-agent-session-usage-limit-chain'
import { refuse } from '#shared/agent-session/failures/agent-session-wire-refusals'
import {
  usageLimitContinueAtForCut,
  usageLimitContinueResetForCut
} from '#shared/native-chat/transcript/continuation/native-chat-usage-limit-auto-continue'

/** Host-local gate shared by admission, drain and Send-now; automatic mail steering and Send-now may join active work. */
type StructuredQueueHold = 'blocked' | 'working' | 'prompt'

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
 *  the reset, later while the account still shows spent, or when a switched account frees the chat.
 *  An unknown reset refuses nothing, and neither does the limit of a provider the chat has left.
 *  While a message waits to switch agents the status names no time, so the limit's own reset decides. */
export async function usageLimitRefusal(
  context: Pick<StructuredAgentSessionMutationContext, 'now'> & {
    readStatusSummary: (
      sessionId: string
    ) => Pick<AgentSessionStatusSummary, 'usageLimitContinue'> | undefined
  },
  ctx: Pick<AgentSessionTurnContext, 'sessionId' | 'journal'>,
  record: AgentSessionRecord | null
) {
  const cut = await ctx.journal.reads.usageLimitCut({ switchingFrom: record?.provider })
  const limited = activeUsageLimitCut(record, cut)
  const published = context.readStatusSummary(ctx.sessionId)?.usageLimitContinue
  const resetsAt = usageLimitContinueResetForCut(published, limited)
  if (!limited || resetsAt === undefined) {
    return null
  }
  const until =
    usageLimitContinueAtForCut(published, { turnItemId: limited.turnItemId, resetsAt }) ?? resetsAt
  return context.now() < until
    ? {
        ok: false as const,
        refusal: refuse(
          'agent_session_operation_invalid',
          { reason: 'usageLimitReached' },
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
 *  person's Stop still shows over it. `limitOnly`: nothing but that limit holds the queue. */
export function pauseOverUsageLimit(
  cut: HostUsageLimitCut | null,
  pauses: readonly DerivedQueuePause[],
  cards: readonly QueuedMessageRow[],
  record: AgentSessionRecord | null
): { pause: DerivedQueuePause | null; limitOnly: boolean } {
  const limited = activeUsageLimitCut(record, cut) !== null
  const pause = visibleResumableQueuePause(
    limited ? pauses.filter((each) => !each.usageLimit) : pauses,
    cards
  )
  return limited && !pause
    ? { pause: visibleResumableQueuePause(pauses, cards), limitOnly: true }
    : { pause, limitOnly: false }
}

const limitHeldLists = new WeakMap<AgentSessionQueuedMessage[], AgentSessionQueuedMessage[]>()

/** The same list keeps the same marked list, so an unchanged queue publishes nothing. `sources`
 *  names the list that differs only in its first card, whose other marked cards are reused. */
export function markLimitHeld(
  list: AgentSessionQueuedMessage[],
  sources: WeakMap<AgentSessionQueuedMessage[], AgentSessionQueuedMessage[]>
): AgentSessionQueuedMessage[] {
  const known = limitHeldLists.get(list)
  if (known) {
    return known
  }
  const mark = (card: AgentSessionQueuedMessage) => ({ ...card, limitHeld: true as const })
  const source = sources.get(list)
  const others = source && markLimitHeld(source, sources)
  const marked = others ? [mark(list[0]!), ...others.slice(1)] : list.map(mark)
  if (others) {
    sources.set(marked, others)
  }
  limitHeldLists.set(list, marked)
  return marked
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
  const acpSteer = input.record ? input.adapter.acpSteerState?.(input.record.sessionId) : undefined
  return Boolean(
    input.record &&
    input.work &&
    (!card.steerIntoTurnItemId ||
      card.steerIntoTurnItemId === input.work.activeTurn()?.item.itemId) &&
    input.child &&
    structuredAgentSessionChildAcceptsInput({ ...input, current: true }) &&
    (!acpSteer || acpSteerCardDisposition(acpSteer, card.body) === 'write') &&
    !codexTurnOptionsDiffer(input.record, effectiveOptions, input.child, input.adapter)
  )
}
