import type { JournalStatusState } from '../../agent-session-journal/status/journal-status-state'
import type {
  StructuredAgentSessionWorkEvidence,
  StructuredAgentSessionSeenEnd,
  StructuredAgentSessionReplacedEnd
} from './structured-agent-session-work-evidence'
import { isHistoricalProviderTimelineItem } from '../../agent-session-timeline/provider-timeline-history'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalRenderItem,
  type AgentJournalSubmission
} from '#shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalTurnScope } from '#shared/agent-session/journal/agent-session-journal-turn-scope'
import { isQueuedAgentJournalSubmission } from '#shared/agent-session/requests/agent-session-queued-submission'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionLatestTurn } from '#shared/agent-session/agent-session-wire'
import type { StructuredAgentSessionWorkScope } from '#shared/agent-session/view/structured-agent-session-main-agent-working'
import { isUnansweredStructuredAgentSessionDispatch } from '#shared/agent-session/requests/structured-agent-session-unanswered-dispatch'
import { admittedStructuredSubmission } from './structured-agent-session-submission-presentation'

type StructuredAgentSessionWorkFacts = {
  item: (id: string) => AgentJournalRenderItem | null
  itemFence: (id: string) => number | undefined
  wroteBeforeOpen: (sequence: number | undefined) => boolean
  runningTurn: () => { item: AgentJournalRenderItem; turnId: string } | null
  recoverableSubmissions: () => AgentJournalSubmission[]
  continuingInput: (id: string) => boolean
  finalizingInput: (id: string) => boolean
  handingOver: (id: string) => boolean
}

/** Missing records retain legacy fence-0 behavior; released/ended generations have no live fence. */
export function structuredAgentSessionLiveFence(
  evidence: StructuredAgentSessionWorkEvidence
): number | null {
  const record = evidence.record
  const lease = record?.ownerObservation
  const fence = record?.currentFence
  if (!lease) {
    return 0
  }
  if (lease.claimStatus === 'released') {
    return null
  }
  if (
    structuredAgentSessionReplacedRuntimeEnded(
      { runtimeFence: fence ?? 0, claimStatus: lease.claimStatus },
      evidence.replaced
    ) ||
    structuredAgentSessionOwnerUnverifiable(evidence)
  ) {
    return null
  }
  const { ended } = evidence
  return ended?.rootGone === true && ended.fence === fence ? null : (fence ?? 0)
}

/** Unreconciled/recovering owners without a local child remain unverifiable, not current work. */
export function structuredAgentSessionOwnerUnverifiable(
  evidence: StructuredAgentSessionWorkEvidence
) {
  const record = evidence.record
  const lease = record?.ownerObservation
  const fence = record?.currentFence
  return (
    (lease?.unreconciled === true || lease?.handoffStage === 'recovering') &&
    evidence.child !== undefined &&
    evidence.child?.fence !== fence
  )
}

/** Replaced runtimes lost their pipes; conflicted terminal claims are outside that proof. */
function structuredAgentSessionReplacedRuntimeEnded(
  lease: Pick<AgentSessionRecord['lease'], 'runtimeFence' | 'claimStatus'>,
  replaced: StructuredAgentSessionReplacedEnd | undefined
): boolean {
  return (
    replaced !== undefined &&
    !replaced.kept &&
    lease.runtimeFence <= replaced.fence &&
    lease.claimStatus !== 'conflicted'
  )
}

function structuredAgentSessionHandsOver(
  journal: Pick<StructuredAgentSessionWorkFacts, 'wroteBeforeOpen'>,
  submission: Pick<
    AgentJournalSubmission,
    'handoverRecorded' | 'dispatchState' | 'handedOverAt' | 'acceptedSequence'
  >
): boolean {
  return (
    isQueuedAgentJournalSubmission(submission) &&
    !journal.wroteBeforeOpen(submission.acceptedSequence)
  )
}

/** A reattached kept writer has run since before the replaced run's fence: its turn and held sends are current. */
function keptWriterLiveFence(
  facts: Pick<
    StructuredAgentSessionWorkFacts,
    'runningTurn' | 'itemFence' | 'recoverableSubmissions'
  >,
  liveFence: number | null,
  replaced: StructuredAgentSessionReplacedEnd | undefined,
  heldSends: (() => ReadonlySet<string> | undefined) | undefined
): number | null {
  if (liveFence === null || !replaced?.kept) {
    return liveFence
  }
  const running = facts.runningTurn()
  const turnFence = running ? facts.itemFence(running.item.itemId) : undefined
  let floor = Math.min(liveFence, replaced.fence, turnFence ?? replaced.fence)
  const held = heldSends?.()
  if (held?.size) {
    for (const send of facts.recoverableSubmissions()) {
      if (held.has(send.clientMessageId) && send.fence < floor) {
        floor = send.fence
      }
    }
  }
  return floor
}

/** Live-work policy reads only named facts from its caller's snapshot. */
export class StructuredAgentSessionWorkPolicy {
  readonly scope: StructuredAgentSessionWorkScope = {
    isCurrentItem: (itemId) => this.isCurrentItem(itemId),
    owesSend: (submission) => this.owesSend(submission)
  }

  readonly liveFence: number | null
  private readonly replaced?: StructuredAgentSessionReplacedEnd

  constructor(
    private readonly facts: StructuredAgentSessionWorkFacts,
    liveFence: number | null,
    /** Invalidate cached work with journal cursor and observed generation-end revision, even if lease writes fail. */
    readonly revision = 0,
    private readonly ended?: StructuredAgentSessionSeenEnd,
    replaced?: StructuredAgentSessionReplacedEnd,
    private readonly ownerUnverifiable = false,
    /** Missing child evidence conservatively holds every unanswered send. */
    private readonly heldSends?: () => ReadonlySet<string> | undefined
  ) {
    this.liveFence = keptWriterLiveFence(facts, liveFence, replaced, heldSends)
    if (!replaced?.kept) {
      this.replaced = replaced
    }
  }

  allowsObservation(): boolean {
    return !this.ownerUnverifiable
  }

  generationEnded(submission: AgentJournalSubmission): boolean {
    if (this.ownerUnverifiable) {
      return false
    }
    const fence = submission.fence
    return (
      (this.liveFence !== null && fence < this.liveFence) ||
      this.liveFence === null ||
      (this.replaced !== undefined && fence <= this.replaced.fence) ||
      (this.ended?.rootGone === true && fence === this.ended.fence)
    )
  }

  /** What a reader that published this answer compares to learn it changed with no row: the live
   *  generation, since every answer here is the journal read through it. Not the revision, which
   *  moves on every generation-end signal: an end that changed nothing is published once. */
  viewKey(): string {
    return `${this.liveFence}${this.ownerUnverifiable ? ':unverifiable' : ''}`
  }

  /** Include held sends/working state; viewKey separately identifies published request markers. */
  workViewKey(): string {
    const sends = this.unansweredSends().map(
      (submission) => `${submission.clientMessageId}:${this.holds(submission) ? 1 : 0}`
    )
    return `${this.viewKey()}|${this.working() ? 1 : 0}|${sends.join(',')}`
  }

  /** A send as clients are told it. One handed to the live child that it no longer holds, with no
   *  answer, reads in doubt: no client counts it as work, and its echo or refusal still settles it. */
  publishedSubmission = (submission: AgentJournalSubmission): AgentJournalSubmission =>
    this.unanswered(submission) && !this.holds(submission)
      ? admittedStructuredSubmission(submission, this.generationEnded(submission))
      : submission

  private unanswered(submission: AgentJournalSubmission): boolean {
    return (
      this.facts.continuingInput(submission.clientMessageId) ||
      (submission.dispatchState === 'pending' &&
        this.facts.finalizingInput(submission.clientMessageId)) ||
      (!isQueuedAgentJournalSubmission(submission) &&
        this.liveFence !== null &&
        isUnansweredStructuredAgentSessionDispatch(submission, this.liveFence))
    )
  }

  private unansweredSends(): AgentJournalSubmission[] {
    return this.facts.recoverableSubmissions().filter((submission) => this.unanswered(submission))
  }

  /** Restate held-send changes even without journal rows. */
  restatedSubmissions(): AgentJournalSubmission[] {
    return this.unansweredSends().map(this.publishedSubmission)
  }

  private holds(submission: AgentJournalSubmission): boolean {
    const held = this.heldSends?.()
    return (
      held === undefined ||
      held.has(submission.clientMessageId) ||
      this.facts.handingOver(submission.clientMessageId)
    )
  }

  isCurrentItem(itemId: string): boolean {
    if (this.liveFence === null) {
      return false
    }
    const item = this.facts.item(itemId)
    if (item && isHistoricalProviderTimelineItem(item, (key) => this.facts.item(key))) {
      return false
    }
    const provenance = this.facts.itemFence(itemId)
    return provenance === undefined || provenance >= this.liveFence
  }

  /** Hand over only this process’s accepted sends; earlier-process sends remain ordinary history. */
  handsOver(submission: AgentJournalSubmission): boolean {
    return structuredAgentSessionHandsOver(this.facts, submission)
  }

  /** A live owner is handing this send over; until its claim the row alone still reads queued. */
  handingOver = (submission: AgentJournalSubmission): boolean =>
    !isQueuedAgentJournalSubmission(submission) ||
    this.facts.finalizingInput(submission.clientMessageId)

  /** Work means admissible queued sends or unanswered sends the live child still holds, never stale delivery rows. */
  owesSend(submission: AgentJournalSubmission): boolean {
    if (isQueuedAgentJournalSubmission(submission)) {
      return this.handsOver(submission)
    }
    return this.unanswered(submission) && this.holds(submission)
  }

  activeTurn(): { item: AgentJournalRenderItem; turnId: string } | null {
    const running = this.facts.runningTurn()
    return running && this.isCurrentItem(running.item.itemId) ? running : null
  }

  activeTurnId(): string | null {
    return this.activeTurn()?.turnId ?? null
  }

  turnScope(): AgentJournalTurnScope {
    const running = this.activeTurn()
    return running ? { kind: 'turn', turnItemId: running.item.itemId } : AGENT_JOURNAL_THREAD_SCOPE
  }

  owesAnySend(): boolean {
    return this.facts.recoverableSubmissions().some((submission) => this.owesSend(submission))
  }

  working(): boolean {
    return this.activeTurnId() !== null || this.owesAnySend()
  }

  /** Project interrupted turns immediately from observed/replaced-runtime death, before settlement persists. */
  diedTurn(): { item: AgentJournalRenderItem; turnId: string } | null {
    const running = this.facts.runningTurn()
    if (!running || this.isCurrentItem(running.item.itemId)) {
      return null
    }
    const fence = this.facts.itemFence(running.item.itemId)
    const { ended, replaced } = this
    const died = ended?.rootGone === true && ended.cause === 'exit' && fence === ended.fence
    return died || (replaced !== undefined && fence !== undefined && fence <= replaced.fence)
      ? running
      : null
  }

  /** Hide ended-generation work; publish interruption or owner uncertainty without implying completion. */
  publishedLatestTurn(latest: AgentSessionLatestTurn | null): AgentSessionLatestTurn | null {
    if (latest?.turn.state !== 'running' || this.isCurrentItem(latest.itemId)) {
      return latest
    }
    if (this.diedTurn()?.item.itemId === latest.itemId) {
      return { ...latest, turn: { ...latest.turn, state: 'interrupted' } }
    }
    return this.ownerUnverifiable
      ? { ...latest, turn: { ...latest.turn, state: 'unverifiable' } }
      : null
  }
}

/** Project proven child death immediately, before durable settlement can land. */
export function withStructuredAgentSessionDiedTurnVerdict(
  state: JournalStatusState,
  died: { turnId: string } | null
): JournalStatusState {
  const request = state.latestRequest
  return died &&
    state.summary.status === 'idle' &&
    request?.kind === 'turn' &&
    request.id === died.turnId &&
    request.turnState === 'running'
    ? { ...state, summary: { ...state.summary, turnOutcome: 'interruption' } }
    : state
}
