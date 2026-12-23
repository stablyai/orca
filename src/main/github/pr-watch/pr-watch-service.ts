import { orderPRWatchOutcome } from './pr-watch-outcome-order'
import { PRChatSweepCadence, sweepGonePRChats } from './pr-watch-chat-retirement'
// The host's CI-line service: chats' verified PR actions start watches the pr-refresh queue reads;
// each new final result on a head becomes one line in every chat that owned the PR when it landed.

import type * as reads from '../../../shared/github/pull-requests/refresh/pull-request-refresh-types'
import { runKeyedSerializedOperation } from '../../../shared/concurrency/keyed-serialized-operations'
import { pullRequestKey } from '../../../shared/native-chat/transcript/notices/native-chat-pull-request-event'
import type { JournalWriterCommit } from '../../native-chat/agent-session-journal/writing/journal-writer-changes'
import type { AgentSessionJournal } from '../../native-chat/agent-session-journal/store/journal-store'
import { resolveGitHubApiRepositoryCandidates } from '../repositories/github-api-repository'
import { observedPRCheckRollup } from '../client/lookup/pr-refresh-outcome-assembly'
import * as refresh from '../pull-requests/refresh/pr-refresh-coordinator'
import {
  prWatchSettled,
  prWatchPlanDueAt,
  prWatchReadPlan,
  type PRWatchJob
} from '../pull-requests/refresh/pr-refresh-watch-jobs'
import { PREarlierHeadJobs } from './pr-earlier-head-jobs'
import { PREventDeliveryTrigger } from './pr-event-delivery'
import { isCommitInPRHead, resolvePRCommitSha } from './pr-head-check-read'
import { createPRWatchHeadRecorder } from './pr-watch-head-recorder'
import { PRPendingActionResume } from './pr-pending-action-resume'
import type { PRVerifiedAction } from './pr-pending-action-types'
import { finishesPRActionCall, type PRPendingActionRow } from './pr-pending-actions'
import { resolvePushRemote } from './pr-push-remote-resolution'
import type { PRChatAction } from './pr-watch-tables'
import { prKeyOf, prWatchCandidate, type PRWatchServiceDeps } from './pr-watch-types'

const ACTION_WINDOW_MS = 14 * 24 * 60 * 60_000
const STARTUP_SPACING_MS = 10_000

type ChatWatch = { candidate: reads.GitHubPRRefreshCandidate; lastActionAt: number }

export class PRWatchService {
  private readonly chatWatches = new Map<string, ChatWatch>()
  private readonly resume: PRPendingActionResume
  private readonly earlierHeads: PREarlierHeadJobs
  private readonly deliveries: PREventDeliveryTrigger
  private readonly applyHeadRead: ReturnType<typeof createPRWatchHeadRecorder>
  private stopObserving: (() => void) | null = null
  private readonly outcomes = new Map<string, Promise<unknown>>()
  private readonly watchUpdates = new Map<string, Promise<void>>()
  private readonly sweeps = new PRChatSweepCadence(() => this.now())
  private readonly now: () => number

  constructor(private readonly deps: PRWatchServiceDeps) {
    this.now = deps.now ?? Date.now
    this.deliveries = new PREventDeliveryTrigger(deps)
    this.applyHeadRead = createPRWatchHeadRecorder(deps, this.deliveries, () => this.stopped)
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
        this.inOrder(prKey, () => this.applyHeadRead(prKey, headSha, rollup, false)),
      logger: deps.logger,
      now: this.now
    })
  }

  async start(): Promise<void> {
    if (this.deps.database.readOnly) {
      return
    }
    this.stopObserving = refresh.addPRRefreshOutcomeObserver((candidate, outcome) => {
      const key = outcome.kind === 'found' ? prKeyOf(outcome.pr) : null
      void this.inOrder(key ?? candidate.cacheKey, () => this.observe(candidate, outcome)).catch(
        this.failed
      )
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
      await this.restoreWatch(prKey, action, this.now() + STARTUP_SPACING_MS * index++)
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
    if (this.stopped) {
      return
    }
    for (const { action, candidate } of verified) {
      this.renewWatch(pullRequestKey(action), action, candidate, this.now())
    }
  }

  /** The chat sweep reconciles every PR, so no other watch update may overlap it. */
  private updateWatches(update: () => Promise<void>): Promise<void> {
    return runKeyedSerializedOperation(this.watchUpdates, 'watches', update)
  }

  private async restoreWatch(prKey: string, action: PRChatAction, dueAt: number): Promise<void> {
    const workspace = this.chatWatches.has(prKey)
      ? null
      : await this.deps.chatWorkspace(action.chatId)
    await this.updateWatches(async () => {
      const existing = this.chatWatches.get(prKey)
      if (this.stopped || (existing && existing.lastActionAt >= action.observedAt)) {
        return
      }
      const candidate =
        existing?.candidate ??
        (workspace && workspace !== 'not-git'
          ? prWatchCandidate(workspace, action.number)
          : undefined)
      if (candidate) {
        this.renewWatch(prKey, action, candidate, dueAt)
      }
    })
  }

  /** Runs inside `updateWatches`. An action time in the future means the clock was set back, so it
   *  cannot date this action; the action's own time replaces it. */
  private renewWatch(
    prKey: string,
    action: PRChatAction,
    candidate: reads.GitHubPRRefreshCandidate,
    dueAt: number
  ): void {
    const current = this.chatWatches.get(prKey)?.lastActionAt
    const dated = current !== undefined && current <= this.now() ? current : undefined
    if (dated !== undefined && dated > action.observedAt) {
      return
    }
    this.chatWatches.set(prKey, {
      candidate,
      lastActionAt: dated === undefined ? action.observedAt : Math.max(dated, action.observedAt)
    })
    refresh.schedulePRWatchRead({ prKey }, candidate, dueAt)
  }

  private isWatched(job: PRWatchJob): boolean {
    if (job.headSha) {
      return this.earlierHeads.has(job)
    }
    const { prKey } = job
    const watch = this.chatWatches.get(prKey)
    if (watch && watch.lastActionAt + ACTION_WINDOW_MS <= this.now()) {
      void this.updateWatches(() => this.endChatWatch(prKey, watch)).catch(this.failed)
      return false
    }
    return watch !== undefined
  }

  /** Ending a watch retains its reported results. */
  private async endChatWatch(prKey: string, watch = this.chatWatches.get(prKey)): Promise<void> {
    if (!watch || this.chatWatches.get(prKey) !== watch) {
      return
    }
    this.chatWatches.delete(prKey)
    refresh.cancelPRWatchRead({ prKey })
    if (!this.stopped) {
      await this.deps.database.write({ kind: 'end', prKey })
    }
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
    const headSha = pr?.headSha
    if (!pr || !headSha || !prKey) {
      return
    }
    await this.resume.verifyRead(candidate, pr, outcome.fetchedAt)
    const active = this.chatWatches.get(prKey)
    if (!active || this.stopped || active.lastActionAt + ACTION_WINDOW_MS <= this.now()) {
      return
    }
    await this.sweepGoneChats(false)
    await this.updateWatches(async () => {
      const watch = this.chatWatches.get(prKey)
      if (this.stopped || !watch) {
        return
      }
      // An action time in the future means the clock was set back, so it cannot date this read.
      if (outcome.fetchedAt < watch.lastActionAt && watch.lastActionAt <= this.now()) {
        return
      }
      const rollup = observedPRCheckRollup(outcome)
      if (rollup) {
        await this.applyHeadRead(prKey, headSha, rollup, true, outcome.fetchedAt)
        if (this.stopped) {
          return
        }
      }
      await (pr.state === 'merged' || pr.state === 'closed'
        ? this.deps.database.write({ kind: 'delete-moved', prKey })
        : this.earlierHeads.scheduleMoved(prKey, watch.candidate))
      if (this.stopped) {
        return
      }
      if (prWatchSettled(pr)) {
        await this.endChatWatch(prKey)
        return
      }
      const plan = prWatchReadPlan(outcome)
      const nextDueAt = plan && prWatchPlanDueAt(plan)
      if (plan && nextDueAt !== null) {
        refresh.schedulePRWatchRead({ prKey }, watch.candidate, nextDueAt, { defer: true, plan })
      }
    })
  }

  private async sweepGoneChats(force: boolean): Promise<void> {
    const due = this.sweeps.due(force)
    if (!due) {
      return
    }
    await this.updateWatches(() =>
      sweepGonePRChats(
        this.deps,
        () => this.stopped,
        this.chatWatches.keys(),
        (id) => this.deliveries.forget(id),
        (key) => this.endChatWatch(key),
        due
      )
    )
  }
  private readonly failed = (error: unknown): void =>
    this.deps.logger.warn('updating CI-line watches failed', { scope: 'pr-watch', error })

  private inOrder<T>(prKey: string, run: () => Promise<T>): Promise<T> {
    return orderPRWatchOutcome(this.outcomes, prKey, run)
  }
}
