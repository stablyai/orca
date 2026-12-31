import type { ChildWorkFilter } from './structured-agent-session-open-child-work'
import { StructuredAgentSessionAcceptedSends } from './structured-agent-session-accepted-sends'
import type { AgentSessionStatusSummary } from '#shared/agent-session/agent-session-wire'
import { createSavedStructuredStatusGroup } from './structured-agent-session-saved-status'
import type { AgentChildWorkEvidence } from '#shared/agent-status/child-work/agent-status-child-work-evidence'
import type { AgentChildWorkView } from '#shared/agent-status/child-work/agent-status-child-work-view'
import type { AgentSessionJournal } from '../../agent-session-journal/store/journal-store'
import type { SqlAgentSessionJournal } from '../../agent-session-journal/store/journal-sql-store'
import { createStructuredAgentSessionStatusReader } from './structured-agent-session-status-reader'
import { StructuredAgentSessionStatusSubscriptions } from './structured-agent-session-status-subscriptions'
import {
  structuredAgentSessionNamingSnapshot,
  structuredAgentSessionNamingSnapshots,
  notifyStructuredStatusObservers,
  notifyStructuredStatusPublication,
  type StatusFeedSession,
  type StatusPublication,
  type StructuredAgentSessionStatusSubscriber,
  type StructuredAgentSessionStatusFeedDeps
} from './structured-agent-session-status-feed-deps'
import {
  renamedStructuredStatusSummary,
  releasedStructuredStatusSummary,
  retainedStructuredStatusSummaries,
  structuredAgentSessionStatusSummary,
  heldStatusSummaries,
  withoutUsageLimitSwitch
} from './structured-agent-session-status-summary'
import { structuredStatusChildWorkFields } from './structured-agent-session-status-child-work'
import type { StructuredAgentSessionJournalProjection } from './structured-agent-session-status-journal-projection'
import {
  permissionReportOnly,
  structuredStatusSummariesEqual
} from './structured-agent-session-status-summary-equality'
import type { StructuredAgentSessionChildWorkProducer } from './structured-agent-session-subagent-rows'
import {
  StructuredAgentSessionStatusOwnership,
  type StructuredAgentSessionStatusPublisher
} from './structured-agent-session-status-ownership'
import {
  StructuredAgentSessionStatusPublishQueue,
  type StatusProjectionObserver
} from './structured-agent-session-status-publish-queue'
import { StructuredSessionWaitReasons } from './structured-agent-session-wait-reasons'

export class StructuredAgentSessionStatusFeed {
  private readonly ownership = new StructuredAgentSessionStatusOwnership(() => this.deps)
  private readonly subscriptions = new StructuredAgentSessionStatusSubscriptions()
  private readonly broadcast = this.subscriptions.broadcast
  // Live chats and shown tabs (all closed chats on stores that can't list tabs); names come from records.
  private readonly published = new Map<string, StatusPublication>()
  private readonly waitReasons = new StructuredSessionWaitReasons()
  private readonly acceptedSends = new StructuredAgentSessionAcceptedSends()
  private readonly publishQueue: StructuredAgentSessionStatusPublishQueue
  readonly journalProjection

  constructor(private readonly deps: StructuredAgentSessionStatusFeedDeps) {
    this.journalProjection = createStructuredAgentSessionStatusReader(deps, this.publish.bind(this))
    this.publishQueue = new StructuredAgentSessionStatusPublishQueue({
      getSession: (sessionId) => this.deps.sessions.get(sessionId),
      readProjection: (sessionId, journal, observed, invalidated) =>
        this.journalProjection(sessionId, journal, observed, invalidated),
      publishProjection: (sessionId, session, projection, options) =>
        this.publishProjection(sessionId, session, projection, options),
      logFailure: this.logFailure
    })
  }

  private logFailure = (scope: string, message: string, sessionId: string, error: unknown): void =>
    this.deps.logger.warn(message, { scope, sessionId, error })

  subscribe(subscriber: StructuredAgentSessionStatusSubscriber): () => void {
    // Naming completion must be observable even if a held journal cannot be read.
    if (!subscriber.rowsOnly && (this.deps.namingActiveSessionIds || this.deps.listConversations)) {
      for (const snapshot of structuredAgentSessionNamingSnapshots(this.deps)) {
        this.subscriptions.emit(subscriber, snapshot)
      }
    }
    // Reproject before registering: existing readers get changes; the new reader gets one snapshot.
    for (const [sessionId] of this.deps.sessions) {
      this.publish(sessionId, undefined, { replay: true })
    }
    const unsubscribe = this.subscriptions.add(subscriber)
    this.subscriptions.emit(subscriber, {
      type: 'snapshot',
      sessions: retainedStructuredStatusSummaries(this.published.values(), this.deps)
    })
    return unsubscribe
  }

  /** Revoke live ownership and remove sink children; with no tab left, its row goes too. */
  close(sessionId: string): void {
    this.waitReasons.forget(sessionId)
    this.publishQueue.cancel(sessionId)
    this.revokeLive(sessionId)
    this.forget(sessionId)
    this.published.delete(sessionId)
  }

  /** Deleted chats' sessions, none live: their rows leave here and every reader, also later ones. */
  remove: StructuredAgentSessionStatusSubscriptions['remove'] = (sessions) => {
    sessions.forEach(({ sessionId }) => {
      this.waitReasons.forget(sessionId)
      this.forget(sessionId)
    })
    this.subscriptions.remove(sessions)
  }

  /** Drop sink roster membership; a live chat keeps its row with refreshed child projections. */
  forget(sessionId: string): void {
    this.waitReasons.forget(sessionId)
    this.acceptedSends.forget(sessionId)
    try {
      this.ownership.forget(sessionId)
    } catch (error) {
      this.logFailure('status-sink-forget', 'status sink forget failed', sessionId, error)
    }
    if (!this.deps.sessions.has(sessionId)) {
      this.published.delete(sessionId)
      return
    }
    const publication = this.published.get(sessionId)
    const previous = publication?.summary
    if (!previous || (!previous.children && !previous.backgroundTasks)) {
      return
    }
    const { children: _children, backgroundTasks: _backgroundTasks, ...rest } = previous
    const retained = {
      ...rest,
      ...this.childWorkFields(sessionId, previous.agent)
    }
    this.published.set(sessionId, {
      summary: retained,
      firstInputSubmissionKey: publication?.firstInputSubmissionKey ?? null
    })
    this.broadcast({ type: 'status', session: retained })
  }

  /** Retain history but clear live authority/Stopping; this host no longer ends that work. */
  revokeLive(sessionId: string): void {
    this.waitReasons.forget(sessionId)
    const publication = this.published.get(sessionId)
    const previous = publication?.summary
    if (!previous) {
      return
    }
    const retained = releasedStructuredStatusSummary(previous)
    this.published.set(sessionId, {
      summary: retained,
      firstInputSubmissionKey: publication?.firstInputSubmissionKey ?? null
    })
    this.sink(retained)
    this.broadcast({ type: 'status', session: retained })
  }

  /** Naming activity is published even when the chat has no retained status row. */
  publishConversationName(sessionId: string): void {
    this.broadcast(structuredAgentSessionNamingSnapshot(this.deps, sessionId))
    this.publishRecordNotes(sessionId)
  }

  publishRecordNotes(sessionId: string): void {
    if (this.deps.sessions.has(sessionId)) {
      this.publish(sessionId)
      return
    }
    const publication = this.published.get(sessionId)
    const summary =
      publication && renamedStructuredStatusSummary(publication.summary, this.deps, sessionId)
    if (publication && summary) {
      this.published.set(sessionId, { ...publication, summary })
      this.broadcast({ type: 'status', session: summary })
    }
  }

  /** Set or clear a temporary external wait reason for this session and broadcast immediately. */
  setWaitReason(
    sessionId: string,
    reason: string | null
  ): { changed: boolean; waitReason: string | null } {
    const publication = this.published.get(sessionId)
    const result = this.waitReasons.set(sessionId, reason, publication?.summary, this.deps.now())
    if (!result.changed) {
      return result
    }
    if (publication) {
      const { waitReason: _previous, ...rest } = publication.summary
      const nextSummary: AgentSessionStatusSummary =
        result.waitReason !== null ? { ...rest, waitReason: result.waitReason } : rest
      this.published.set(sessionId, { ...publication, summary: nextSummary })
      const session = this.deps.sessions.get(sessionId)
      this.sink(
        nextSummary,
        this.deps.rowRetired?.(sessionId) ? undefined : session?.params.location
      )
      this.broadcast({ type: 'status', session: nextSummary })
    } else if (this.deps.sessions.has(sessionId)) {
      void this.publish(sessionId)
    }
    return result
  }

  readPublished = (sessionId: string) => this.published.get(sessionId)?.summary
  /** The current work the published summary was read with; a live chat's, as of its last publish. */
  readPublishedWork = (sessionId: string) => this.published.get(sessionId)?.work

  /** Seed unopened lists and the phone sink without reactions or saved-status writes. */
  publishSavedGroup = createSavedStructuredStatusGroup(
    () => this.deps,
    this.published,
    this.sink.bind(this),
    this.broadcast.bind(this)
  )

  publish(
    sessionId: string,
    journal?: AgentSessionJournal | SqlAgentSessionJournal,
    options?: { replay?: boolean },
    observed?: StatusProjectionObserver
  ): void | Promise<void> {
    return this.publishQueue.publish(sessionId, journal, options, observed)
  }

  private publishProjection(
    sessionId: string,
    session: StatusFeedSession,
    projection: StructuredAgentSessionJournalProjection,
    options?: { replay?: boolean }
  ): void {
    const record = this.deps.getConversation(sessionId)
    this.retireSettledChildrenOnNewTurn(sessionId, session, projection)
    const switchCut = projection.signedOutContinue ?? projection.usageLimitCut
    const switchHold = this.deps.switchHoldsEnd?.(sessionId, switchCut) ?? false
    const pendingSwitch = switchHold !== false && switchHold !== 'moved'
    const usageLimitContinue = pendingSwitch
      ? undefined
      : this.deps.readUsageLimitContinue?.(sessionId, switchCut)
    const switchHeld =
      pendingSwitch ||
      (switchHold === 'moved' &&
        (switchCut?.switchOnly ||
          switchCut?.signedOut !== undefined ||
          (usageLimitContinue?.state === 'scheduled' &&
            usageLimitContinue.limitedAccount === undefined &&
            (usageLimitContinue.continueAt ?? usageLimitContinue.resetsAt) <= this.deps.now())))
    const rawSummary = structuredAgentSessionStatusSummary({
      sessionId,
      session,
      starting: this.deps.starting?.(sessionId),
      lastActivityAt: projection.lastActivityAt,
      record,
      state: projection.state,
      stopping: projection.stopping,
      compacting: this.deps.compacting?.(sessionId) === true,
      replyItemEvents: projection.work?.activeTurnItemEvents,
      usageLimitContinue: switchHeld ? undefined : usageLimitContinue,
      runningPermissionMode: this.deps.runningPermissionMode?.(sessionId),
      childWork: this.childWorkFields(sessionId, session.params.provider),
      namingFailure: this.deps.namingFailure?.(sessionId),
      now: this.deps.now
    })
    const activeWaitReason = this.waitReasons.reconcile(sessionId, rawSummary, options)
    const summaryWithWaitReason = activeWaitReason
      ? { ...rawSummary, waitReason: activeWaitReason }
      : rawSummary
    const cut = switchCut
    const { held, summary } = heldStatusSummaries(
      summaryWithWaitReason,
      switchHeld,
      switchHold,
      cut
    )
    notifyStructuredStatusPublication(this.deps, held)
    const publication = this.published.get(sessionId)
    const previous = publication?.summary
    const summaryChanged = !previous || !structuredStatusSummariesEqual(previous, summary)
    const inputChanged = publication?.firstInputSubmissionKey !== projection.firstInputSubmissionKey
    const reportOnly = !inputChanged && permissionReportOnly(previous, summary)
    if (!summaryChanged && !inputChanged) {
      if (publication) {
        // Keep the journal clock current for explicit reads without broadcasting duplicate statuses.
        publication.summary = summary
        publication.work = projection.work ?? publication.work
      }
      if (!this.ownership.matchesLocation(sessionId, session.params.location)) {
        this.sink(held, this.deps.rowRetired?.(sessionId) ? undefined : session.params.location)
      }
      return
    }
    this.published.set(sessionId, {
      summary,
      firstInputSubmissionKey: projection.firstInputSubmissionKey,
      ...(projection.work ? { work: projection.work } : {})
    })
    if (summaryChanged) {
      if (!reportOnly || !this.ownership.matchesLocation(sessionId, session.params.location)) {
        this.sink(held, this.deps.rowRetired?.(sessionId) ? undefined : session.params.location)
      }
      this.broadcast({ type: 'status', session: summary })
    }
    notifyStructuredStatusObservers(this.deps, held, withoutUsageLimitSwitch(previous), {
      reportOnly,
      replay: options?.replay === true,
      firstInputSubmissionKey: projection.firstInputSubmissionKey
    })
  }

  /** Retain settled children until the next accepted send to reject late revival and allow final outcomes.
   * Live work keeps its owner; provider exit settles unknown, while host release removes all records. */
  private retireSettledChildrenOnNewTurn(
    sessionId: string,
    session: StatusFeedSession,
    projection: StructuredAgentSessionJournalProjection
  ): void {
    const started = this.acceptedSends.observe(sessionId, projection, this.deps.now)
    if (started) {
      this.ownership.admitChildWork(this.deps, sessionId, session, [started])
    }
  }

  lastSendAt = (sessionId: string) => this.acceptedSends.lastAt(sessionId)

  /** Exclude per-tick usage from global broadcasts; chat background channels retain it. */
  private childWorkFields = (
    sessionId: string,
    provider: StatusFeedSession['params']['provider']
  ): Pick<AgentSessionStatusSummary, 'children' | 'backgroundTasks'> =>
    structuredStatusChildWorkFields(this.readChildWork(sessionId), provider)

  publishChildWork(
    sessionId: string,
    evidence: AgentChildWorkEvidence[],
    producer?: StructuredAgentSessionChildWorkProducer,
    observed?: StatusProjectionObserver,
    onDrained?: () => void
  ): void {
    const publish = (session: StatusFeedSession, drained: boolean): void => {
      if (this.ownership.admitChildWork(this.deps, sessionId, session, evidence, producer)) {
        this.publish(sessionId, session.journal, undefined, observed)
        if (drained) {
          onDrained?.()
        }
      }
    }
    this.ownership.publishChildWorkAfterWrites(this.deps, sessionId, evidence, producer, publish)
  }

  drainChildWork = (sessionId?: string): Promise<void> =>
    this.deps.drainChildWork?.(sessionId) ?? Promise.resolve()

  readCommandDetail = (id: string, childWorkId: string) =>
    this.ownership.readCommandDetail(id, childWorkId)

  private readChildSafe<T>(sessionId: string, read: () => T, fallback: T): T {
    try {
      return read()
    } catch (error) {
      this.logFailure('child-work-read', 'child work read failed', sessionId, error)
      return fallback
    }
  }
  readChildWork = (sessionId: string): AgentChildWorkView[] | undefined =>
    this.readChildSafe(sessionId, () => this.ownership.readChildWork(sessionId), undefined)
  childWorkOpen = (sessionId: string, filter?: ChildWorkFilter): boolean =>
    this.ownership.childWorkOpen(sessionId, filter)
  captureChildWorkStops = (sessionId: string, handleIds: readonly string[]) =>
    this.ownership.captureChildWorkStops(sessionId, handleIds)
  childWorkIncomplete = (sessionId: string): boolean =>
    this.readChildSafe(sessionId, () => this.ownership.childWorkIncomplete(sessionId), false)

  readChildWorkRecords = (sessionId: string) => this.ownership.readChildWorkRecords(sessionId)

  private sink(
    summary: AgentSessionStatusSummary,
    location?: StatusFeedSession['params']['location'],
    publisher?: StructuredAgentSessionStatusPublisher
  ): void {
    try {
      this.ownership.publish(summary, location, publisher)
    } catch (error) {
      this.logFailure('status-sink-publish', 'status sink publish failed', summary.sessionId, error)
    }
  }
}
