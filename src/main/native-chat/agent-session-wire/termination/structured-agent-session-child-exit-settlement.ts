// What an exited child's leftovers are settled to, from the journal before and after its last writes.

import { agentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import { PROVIDER_EXIT_ROW_PREFIX } from '#shared/agent-session/lifecycle/stopping/agent-session-stop-row-identity'
import { structuredAgentSessionFailureWordsContext } from '../operations/structured-agent-session-send-preparation'
import type { StructuredAgentSessionProviderChild } from '../host/structured-agent-session-host-types'
import type {
  StructuredAgentSessionChildExitContext,
  StructuredAgentSessionChildExitSession
} from './structured-agent-session-child-exit-context'
import type { StructuredAgentSessionChildExit } from './structured-agent-session-child-exit-record'
import type { StructuredAgentSessionChildExitVerdict } from './structured-agent-session-child-exit-verdict'
import type { StructuredAgentSessionExitSettlement } from './structured-agent-session-leftover-settlement'
import {
  captureUnfinishedStructuredAgentSessionWork,
  unfinishedStructuredAgentSessionWorkWasInterrupted,
  type StructuredAgentSessionUnfinishedWork
} from './structured-agent-session-unfinished-work'

type ExitJournal = StructuredAgentSessionChildExitSession['journal']
type ExitJournalGeneration = Awaited<ReturnType<ExitJournal['reads']['generation']>>

type ChildExitSettlementInput = {
  context: Pick<StructuredAgentSessionChildExitContext, 'now' | 'startFlights' | 'startupAttempts'>
  sessionId: string
  journal: ExitJournal
  record: AgentSessionRecord
  child: StructuredAgentSessionProviderChild
  exit: StructuredAgentSessionChildExit
  verdict: StructuredAgentSessionChildExitVerdict
  observedAt: number
  heldSends: ReadonlySet<string> | undefined
  abortedBoundHandover: boolean
  unfinishedWork: StructuredAgentSessionUnfinishedWork
  after: ExitJournalGeneration
}

/** Work the agent left open; read right after its last writes, while its handovers are still live. */
export function unfinishedWorkAtChildExit(
  journal: ExitJournal,
  before: ExitJournalGeneration
): StructuredAgentSessionUnfinishedWork {
  const fences = new Map(before.itemFences)
  return captureUnfinishedStructuredAgentSessionWork({
    handoverJournal: journal,
    snapshot: () => before,
    submissions: () => before.submissions,
    itemFence: (id) => fences.get(id)
  })
}

export function structuredAgentSessionChildExitSettlement(
  input: ChildExitSettlementInput
): StructuredAgentSessionExitSettlement {
  const { context, sessionId, child, verdict, observedAt, after } = input
  const { expected, reportedFailure } = verdict
  const startFailed = owesStartFailure(verdict, input.exit, input.unfinishedWork)
  const bodies = new Map(after.items.map((item) => [item.itemId, item.body]))
  return {
    ownerFence: child.fence,
    ...(input.exit.deathEvidenceKind ? { deathEvidenceKind: input.exit.deathEvidenceKind } : {}),
    ...(verdict.outcomeLost ? { outcomeLost: true as const } : {}),
    settlementId: `${expected ? 'expected-close:' : PROVIDER_EXIT_ROW_PREFIX}${sessionId}:${child.fence}:${child.generation ?? 'unknown'}`,
    pendingSubmissionReason: expected
      ? 'provider_closed_before_acknowledgement'
      : 'provider_exited_before_acknowledgement',
    // Provider-settled turns stand; fallback interruption applies journal Stop classification.
    verdict: { state: 'interrupted', completedAt: expected ? context.now() : observedAt },
    failureTextContext: structuredAgentSessionFailureWordsContext(input.record, {
      submissions: () => after.submissions,
      itemBody: (id) => bodies.get(id) ?? null
    }),
    // Failed starts need explicit wording because no response can carry the reason.
    showUnexpectedExitOutcome:
      startFailed || input.abortedBoundHandover || (!expected && exitInterruptedWork(input)),
    ...(reportedFailure ? { exitFailure: reportedFailure } : {}),
    ...(startFailed && child.generation
      ? {
          exitedDuringStartup: {
            generation: child.generation,
            owned:
              context.startFlights?.ownsChild(sessionId, child) ||
              context.startupAttempts?.ownsOpen(sessionId, child)
          }
        }
      : {}),
    // Proven exit can refine earlier unverifiable rows.
    exit: { ownerFence: child.fence, observedAt },
    ...(verdict.unrunSends.kind === 'cancel'
      ? { unrunRejection: agentSessionFailureFact('cancelled') }
      : {})
  }
}

/** Quiet idle starts owe no failure row unless work was handed to them; nothing reached a kept
 *  agent that had ended before its acquisition. */
function owesStartFailure(
  { duringStartup, expected, reportedFailure }: StructuredAgentSessionChildExitVerdict,
  exit: StructuredAgentSessionChildExit,
  unfinishedWork: StructuredAgentSessionUnfinishedWork
): boolean {
  if (!duringStartup || exit.endedBeforeAcquire) {
    return false
  }
  if (!expected) {
    return true
  }
  // Of the closes Orca asks for, only a host Stop reports a failure.
  return reportedFailure !== undefined && unfinishedWork.hadUnsettledSubmissions
}

function exitInterruptedWork(input: ChildExitSettlementInput): boolean {
  const { journal, child, observedAt, after } = input
  const fences = new Map(after.itemFences)
  const sends = new Map(after.submissions.map((send) => [send.clientMessageId, send]))
  return unfinishedStructuredAgentSessionWorkWasInterrupted(
    input.unfinishedWork,
    {
      handoverJournal: journal,
      snapshot: () => after,
      submissions: () => after.submissions,
      submission: (id) => sends.get(id),
      itemFence: (id) => fences.get(id)
    },
    observedAt,
    { ownerFence: child.fence, observedAt },
    input.heldSends
  )
}
