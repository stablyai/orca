import {
  createPRWatchUpdateQueue,
  orderPRWatchOutcome,
  PRReviewScanQueue
} from './pr-watch-outcome-order'
import { PRChatSweepCadence, sweepGonePRChats } from './pr-watch-chat-retirement'
// Verified PR actions start watches that deliver CI and bot review notices to owning chats.

import type * as reads from '../../../shared/github/pull-requests/refresh/pull-request-refresh-types'
import { pullRequestKey } from '../../../shared/native-chat/transcript/notices/native-chat-pull-request-event'
import type { JournalWriterCommit } from '../../native-chat/agent-session-journal/journal-writer-changes'
import type { AgentSessionJournal } from '../../native-chat/agent-session-journal/journal-store'
import { resolveGitHubApiRepositoryCandidates } from '../repositories/github-api-repository'
import { observedPRCheckRollup } from '../client/lookup/pr-refresh-outcome-assembly'
import * as refresh from '../pull-requests/refresh/pr-refresh-coordinator'
import { prWatchSettled, type PRWatchJob } from '../pull-requests/refresh/pr-refresh-watch-jobs'
import { PREarlierHeadJobs } from './pr-earlier-head-jobs'
import { PR_REVIEW_READ_INTERVAL_MS, type PRReviewWatch } from './pr-review-observations'
import { PREventDeliveryTrigger } from './pr-event-delivery'
import { isCommitInPRHead, resolvePRCommitSha } from './pr-head-check-read'
import { PRPendingActionResume } from './pr-pending-action-resume'
import type { PRVerifiedAction } from './pr-pending-action-types'
import { finishesPRActionCall, type PRPendingActionRow } from './pr-pending-actions'
import { resolvePushRemote } from './pr-push-remote-resolution'
import type { PRChatAction } from './pr-watch-tables'
import { prKeyOf, prWatchCandidate, type PRWatchServiceDeps } from './pr-watch-types'

const ACTION_WINDOW_MS = 14 * 24 * 60 * 60_000
const STARTUP_SPACING_MS = 10_000

type ChatWatch = PRReviewWatch & { lastActionAt: number }

export class PRWatchService {
  private readonly chatWatches = new Map<string, ChatWatch>()
  private readonly resume: PRPendingActionResume
  private readonly earlierHeads: PREarlierHeadJobs
  private readonly deliveries: PREventDeliveryTrigger
  private stopObserving: (() => void) | null = null
  private readonly outcomes = new Map<string, Promise<unknown>>()
  private readonly reviewScans: PRReviewScanQueue
  private readonly updateWatches = createPRWatchUpdateQueue()
  private readonly sweeps = new PRChatSweepCadence(() => this.now())
  private readonly now: () => number

  constructor(private readonly deps: PRWatchServiceDeps) {
    this.now = deps.now ?? Date.now
    this.resume = new PRPendingActionResume({
      ...deps,
      repositories: async ({ repoPath, connectionId, wslDistro }) =>
        (await resolveGitHubApiRepositoryCandidates(repoPath, connectionId, { wslDistro }))
          .candidates,
      resolvePushRemote,
      readAfterPush: (candidate) => refresh.enqueuePRRefresh(candidate, 'post-push'),
      resolveCommitSha: resolvePRCommitSha,
      isCommitInPRHead,
      settle: (row, indices, verified) =>
        this.updateWatches(() => this.settleActions(row, indices, verified)),
      now: this.now
    })
    this.earlierHeads = new PREarlierHeadJobs({
      database: deps.database,
      apply: (prKey, headSha, rollup) =>
        orderPRWatchOutcome(this.outcomes, prKey, () =>
          this.deliveries.recordHead(
            { prKey, headSha, rollup, isCurrentHead: false, observedAt: this.now() },
            this.isStopped
          )
        ),
      logger: deps.logger,
      now: this.now
    })
    this.deliveries = new PREventDeliveryTrigger(deps)
    this.reviewScans = new PRReviewScanQueue(deps, this.now, (chatIds) =>
      this.deliveries.owe(chatIds)
    )
  }

  async start(): Promise<void> {
    if (this.deps.database.readOnly) {
      return
    }
    this.stopObserving = refresh.addPRRefreshOutcomeObserver((candidate, outcome) => {
      const key = outcome.kind === 'found' ? prKeyOf(outcome.pr) : null
      void orderPRWatchOutcome(this.outcomes, key ?? candidate.cacheKey, () =>
        this.observe(candidate, outcome)
      ).catch(this.failed)
    })
    refresh.setPRWatchJobHooks({
      isWatched: (job) => this.isWatched(job),
      readHeadChecks: (job, candidate) => this.earlierHeads.read(job, candidate)
    })
    await this.sweepGoneChats(true)
    if (this.stopped) {
      return
    }
    await this.deliveries.load()
    if (this.stopped) {
      return
    }
    const active = await this.deps.database.write({
      kind: 'active',
      now: this.now(),
      windowMs: ACTION_WINDOW_MS
    })
    if (this.stopped) {
      return
    }
    let index = 0
    for (const [prKey, action] of active) {
      await this.watchChatPR(prKey, action, this.now() + STARTUP_SPACING_MS * index++)
      if (this.stopped) {
        return
      }
    }
    for (const [prKey, watch] of this.chatWatches) {
      index = await this.earlierHeads.scheduleMoved(prKey, watch.candidate, index)
      if (this.stopped) {
        return
      }
    }
    await this.deps.database.write({
      kind: 'retire',
      now: this.now(),
      windowMs: ACTION_WINDOW_MS,
      held: [...this.chatWatches.keys()]
    })
    if (this.stopped) {
      return
    }
    this.resume.drain()
  }

  private readonly isStopped = (): boolean => this.stopped

  private get stopped(): boolean {
    return this.deps.database.isClosed || !this.stopObserving
  }

  stop(): void {
    this.stopObserving?.()
    this.stopObserving = null
    refresh.setPRWatchJobHooks(null)
    for (const prKey of this.chatWatches.keys()) {
      refresh.cancelPRWatchRead({ prKey })
    }
    this.resume.clear()
    this.earlierHeads.clear()
    this.chatWatches.clear()
  }

  observeCommittedRows(
    chatId: string,
    journal: AgentSessionJournal,
    rows: JournalWriterCommit | undefined
  ): void {
    if (this.deps.database.readOnly) {
      return
    }
    if (finishesPRActionCall(rows)) {
      this.resume.drain()
    }
    this.deliveries.committed(chatId, journal, rows)
  }

  private async settleActions(
    row: PRPendingActionRow,
    indices: number[],
    verified: PRVerifiedAction[]
  ): Promise<void> {
    if (this.stopped) {
      return
    }
    await this.deps.database.write({ kind: 'settle', row, indices, verified })
    for (const { action, candidate } of verified) {
      await this.watchChatPR(pullRequestKey(action), action, this.now(), candidate)
    }
  }

  private async watchChatPR(
    prKey: string,
    action: PRChatAction,
    dueAt: number,
    known?: reads.GitHubPRRefreshCandidate
  ): Promise<void> {
    const existing = this.chatWatches.get(prKey)
    let candidate = known ?? existing?.candidate
    if (!candidate) {
      const repo = await this.deps.chatWorkspace(action.chatId)
      const installed = this.chatWatches.get(prKey)
      if (installed) {
        installed.lastActionAt = Math.max(installed.lastActionAt, action.observedAt)
        return
      }
      candidate = repo && repo !== 'not-git' ? prWatchCandidate(repo, action.number) : undefined
    }
    if (!candidate || this.stopped) {
      return
    }
    this.chatWatches.set(prKey, {
      ...existing,
      candidate,
      lastActionAt: Math.max(existing?.lastActionAt ?? 0, action.observedAt)
    })
    refresh.schedulePRWatchRead({ prKey }, candidate, dueAt)
  }

  private isWatched(job: PRWatchJob): boolean {
    if (job.headSha) {
      return this.earlierHeads.has(job)
    }
    const watch = this.chatWatches.get(job.prKey)
    if (watch && watch.lastActionAt + ACTION_WINDOW_MS <= this.now()) {
      void this.updateWatches(() => this.endChatWatch(job.prKey, watch)).catch(this.failed)
      return false
    }
    return watch !== undefined
  }

  /** Ending a watch retains its reported results. */
  private async endChatWatch(prKey: string, watch = this.chatWatches.get(prKey)): Promise<void> {
    if (this.stopped || !watch || this.chatWatches.get(prKey) !== watch) {
      return
    }
    this.chatWatches.delete(prKey)
    refresh.cancelPRWatchRead({ prKey })
    await this.deps.database.write({ kind: 'end', prKey })
  }

  private activeWatch(prKey: string): ChatWatch | undefined {
    const watch = this.chatWatches.get(prKey)
    return !this.stopped && watch && watch.lastActionAt + ACTION_WINDOW_MS > this.now()
      ? watch
      : undefined
  }

  private async observe(
    candidate: reads.GitHubPRRefreshCandidate,
    outcome: reads.PRRefreshOutcome
  ): Promise<void> {
    if (this.stopped) {
      return
    }
    if (outcome.kind === 'no-pr') {
      await this.resume.noteNoPR(candidate, outcome.fetchedAt)
    }
    const pr = outcome.kind === 'found' ? outcome.pr : null
    const prKey = pr ? prKeyOf(pr) : null
    if (!pr?.headSha || !prKey || outcome.kind !== 'found') {
      return
    }
    await this.resume.verifyRead(candidate, pr, outcome.fetchedAt)
    const watch = this.activeWatch(prKey)
    if (!watch) {
      return
    }
    await this.sweepGoneChats(false)
    const rollup = observedPRCheckRollup(outcome)
    if (rollup) {
      await this.deliveries.recordHead(
        { prKey, headSha: pr.headSha, rollup, isCurrentHead: true, observedAt: outcome.fetchedAt },
        this.isStopped
      )
    }
    if (this.stopped || this.chatWatches.get(prKey) !== watch) {
      return
    }
    const settled = prWatchSettled(pr)
    const reopened = !settled && this.reviewScans.isSettling(prKey, watch)
    void this.reviewScans
      .start(
        prKey,
        watch,
        settled,
        () => this.activeWatch(prKey),
        (complete, isLatest) =>
          orderPRWatchOutcome(this.outcomes, prKey, () =>
            this.updateWatches(async () => {
              if (!isLatest() || this.stopped || this.chatWatches.get(prKey) !== watch) {
                return
              }
              if (complete || !this.activeWatch(prKey)) {
                return this.endChatWatch(prKey)
              }
              refresh.schedulePRWatchRead(
                { prKey },
                watch.candidate,
                this.now() + PR_REVIEW_READ_INTERVAL_MS
              )
            })
          )
      )
      .catch(this.failed)
    return this.updateWatches(async () => {
      if (this.activeWatch(prKey) === watch) {
        await this.earlierHeads.afterCurrentRead(prKey, watch.candidate, outcome, reopened)
      }
    })
  }

  private sweepGoneChats(force: boolean): Promise<void> {
    const due = this.sweeps.due(force)
    if (!due) {
      return Promise.resolve()
    }
    return this.updateWatches(() =>
      sweepGonePRChats(
        this.deps,
        this.isStopped,
        this.chatWatches.keys(),
        (id) => this.deliveries.forget(id),
        (key) => this.endChatWatch(key),
        due
      )
    )
  }
  private readonly failed = (error: unknown): void =>
    this.deps.logger.warn('updating CI-line watches failed', { scope: 'pr-watch', error })
}
