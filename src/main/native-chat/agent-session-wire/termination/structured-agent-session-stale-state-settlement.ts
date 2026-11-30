import { providerTimelineExecutionItems } from '../../agent-session-timeline/provider-timeline-history'
// Plan against queued journal state; death/replacement proof interrupts only matching owners,
// otherwise settle unverifiable and revise when later proof arrives.

import type { AgentSessionReplacedRuntime } from '../../../runtime/agent-session/ownership/agent-session-replaced-runtime'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalRenderItem,
  type AgentJournalItemBody
} from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalTurnScope } from '../../../../shared/agent-session/journal/agent-session-journal-turn-scope'
import { isRootAgentJournalItem } from '../../../../shared/agent-session/journal/agent-session-journal-producer'
import { readAgentJournalTurn } from '../../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import type { AgentSessionDeathEvidence } from '../../../../shared/agent-session/lifecycle/leases/agent-session-death-evidence'
import type { AgentSessionFailureWordsContext } from '../../../../shared/agent-session/failures/agent-session-failure-words'
import { journalPendingSubmissionResolutions } from '../../agent-session-journal/submissions/journal-pending-submission-recovery'
import { DISPATCH_DOUBT_PROVIDER_EXITED } from '../../agent-session-journal/projection/journal-dispatch-doubt-reasons'
import type { JournalLifecycleMutationInput } from '../../agent-session-journal/writing/journal-lifecycle-mutation'
import type { ResolveDispatchInput } from '../../agent-session-journal/journal-store-contracts'
import type { SqlAgentSessionJournal } from '../../agent-session-journal/journal-sql-store'
import type { UnopenedSendJournal } from '../delivery/structured-agent-session-unopened-send-withdrawal'
import type { TurnVerdictJournal } from './structured-agent-session-stale-turn-verdict'
import { lostLiveWorkJournalBody } from '../../agent-session-journal/item-lifecycle/journal-subagent-liveness'
import {
  endedUnseenMessageBody,
  runningCallEnd,
  terminalAgentJournalBody
} from '../../agent-session-journal/item-lifecycle/journal-terminal-settlement'
import {
  endedByPersonsStop,
  provenUnverifiableTurnRevisions,
  provenUnverifiedToolCallRevisions,
  lastProvenTurnLiveAt,
  runningTurnLifecycleRevisions,
  turnVerdictFromDeathEvidence,
  turnVerdictFromReplacedRuntime
} from './structured-agent-session-stale-turn-verdict'
import { settledRootTurnScope } from './structured-agent-session-exit-turn-scope'
import {
  isUnverifiableTurn,
  staleStopRow,
  type StaleCut
} from './structured-agent-session-stale-stop-row'
import { isInProgressStructuredAgentSessionItem } from './structured-agent-session-unfinished-work'

import type { AgentJournalCursor } from '../../../../shared/agent-session/journal/agent-session-journal-identity'

export type StaleStructuredAgentSessionStateJournal = TurnVerdictJournal & {
  cursor: () => AgentJournalCursor
  statusRead: () => { items: readonly AgentJournalRenderItem[] }
  itemBody: (itemId: string) => AgentJournalItemBody | null
  inputOrder: NonNullable<UnopenedSendJournal['inputOrder']>
}

export type StaleStructuredAgentSessionStateInput = {
  journal: StaleStructuredAgentSessionStateJournal
  sessionId: string
  fence: number
  acquisitionGeneration: string | null
  deathEvidence: AgentSessionDeathEvidence | null
  /** Replaced owners lost their transports with their runtime. */
  replaced?: AgentSessionReplacedRuntime
  failureTextContext?: AgentSessionFailureWordsContext
  /** Settle owners below this fence, including unanswered handoffs; absent settles all items but no sends. */
  below?: number
}

export async function settleStaleStructuredAgentSessionState(
  input: Omit<StaleStructuredAgentSessionStateInput, 'journal'> & {
    journal: Pick<SqlAgentSessionJournal, 'settleStaleState'>
  }
): Promise<number> {
  const { journal, ...facts } = input
  return journal.settleStaleState(facts)
}

export function planStaleStructuredAgentSessionState(
  input: StaleStructuredAgentSessionStateInput
): {
  mutations: JournalLifecycleMutationInput[]
  dispatches: ResolveDispatchInput[]
} {
  const { journal, below } = input
  const ended = (fence: number | undefined) =>
    below === undefined || (fence !== undefined && fence < below)
  const items = providerTimelineExecutionItems(journal.statusRead().items).filter((item) =>
    ended(journal.itemFence(item.itemId))
  )
  const dispatches =
    below === undefined
      ? []
      : journalPendingSubmissionResolutions(
          journal.inputOrder.recoverableSubmissions().filter((entry) => ended(entry.fence)),
          input.fence,
          // Unanswered handover proves uncertainty, never non-delivery.
          { reason: DISPATCH_DOUBT_PROVIDER_EXITED }
        )
  return { mutations: staleMutations(input, items), dispatches }
}

function staleMutations(
  input: StaleStructuredAgentSessionStateInput,
  items: readonly AgentJournalRenderItem[]
): JournalLifecycleMutationInput[] {
  const { journal, replaced } = input
  const deathVerdictFor = (item: AgentJournalRenderItem) =>
    turnVerdictFromDeathEvidence(
      input.deathEvidence,
      journal.itemFence(item.itemId),
      lastProvenTurnLiveAt(journal, item)
    )
  const replacedVerdictFor = (item: AgentJournalRenderItem) =>
    turnVerdictFromReplacedRuntime(
      replaced,
      journal.itemFence(item.itemId),
      lastProvenTurnLiveAt(journal, item)
    )
  const verdictFor = (item: AgentJournalRenderItem) => {
    const byDeath = deathVerdictFor(item)
    return byDeath.state === 'interrupted' ? byDeath : replacedVerdictFor(item)
  }
  const mutations = provenUnverifiedToolCallRevisions(items, input.deathEvidence, journal, replaced)
  for (const item of items) {
    // Honor existing personal Stop; only running turns need new evidence.
    const end = runningCallEnd(item.turnScope, (id) => journal.itemBody(id), verdictFor(item).state)
    const terminal = endedUnseenMessageBody(item.body) ?? terminalAgentJournalBody(item.body, end)
    const body = lostLiveWorkJournalBody(terminal ?? item.body) ?? terminal
    if (body) {
      mutations.push({
        kind: 'item',
        itemId: item.itemId,
        body,
        turnScope: item.turnScope ?? AGENT_JOURNAL_THREAD_SCOPE
      })
    }
  }
  const proven = provenUnverifiableTurnRevisions(items, input.deathEvidence, journal, replaced)
  const turnEnds = [
    ...items.flatMap((item) => runningTurnLifecycleRevisions([item], verdictFor(item))),
    ...proven
  ]
  mutations.push(...turnEnds)
  const staleCutOf = (item: AgentJournalRenderItem, unverifiable: boolean): StaleCut => {
    const fence = journal.itemFence(item.itemId)
    if (
      unverifiable
        ? fence !== undefined && fence === input.deathEvidence?.ownerFence
        : deathVerdictFor(item).state === 'interrupted'
    ) {
      return { by: 'death' }
    }
    return fence !== undefined && replacedVerdictFor(item).state === 'interrupted'
      ? { by: 'replaced', fence }
      : null
  }
  // A finished lead's live background work is cut too, from whichever turn started it; its row
  // goes in the newest turn, the one Continue and restart recovery read.
  const newestTurn = items.findLast(
    (item) => isRootAgentJournalItem(item) && readAgentJournalTurn(item.body) !== null
  )
  const cutWork: { scope?: AgentJournalTurnScope } = {}
  const stopRow = staleStopRow(input, items, (item) => {
    const unverifiable = isUnverifiableTurn(item)
    const lostWork = lostLiveWorkJournalBody(item.body) !== null
    if (!unverifiable && !lostWork && !isInProgressStructuredAgentSessionItem(item)) {
      return null
    }
    const cut = staleCutOf(item, unverifiable)
    if (cut && lostWork && newestTurn) {
      cutWork.scope = { kind: 'turn', turnItemId: newestTurn.itemId }
    }
    return cut
  })
  if (stopRow && !endedByPersonsStop(journal, turnEnds)) {
    const settled = settledRootTurnScope(items, turnEnds)
    mutations.unshift({
      ...stopRow,
      turnScope: settled.kind === 'thread' ? (cutWork.scope ?? settled) : settled
    })
  }
  return mutations
}
