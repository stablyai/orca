import type {
  GitHubPRRefreshAlias,
  GitHubPRRefreshCandidate
} from '#shared/github/pull-requests/refresh/pull-request-refresh-types'
import {
  preparePRBranchRead,
  type PreparedPRBranchRead,
  type PRReadSettlement
} from '../../client/lookup/pr-for-branch-outcome'
import {
  completePRBranchRead,
  type PRBranchReadResult
} from '../../client/lookup/pr-branch-read-resources'
import {
  bypassesFreshnessDelay,
  candidateReadRequest,
  freshQueuedPROutcome,
  isBackground,
  validateCandidate
} from './pr-refresh-candidate-policy'
import type { PRRefreshEventPublisher } from './pr-refresh-event-publisher'
import type { PRRefreshPacing } from './pr-refresh-pacing'
import type { PRRefreshQueue, PRRefreshQueueEntry } from './pr-refresh-queue'
import { PRRefreshRowGroup, rowsToReadTogether } from './pr-refresh-row-group'
import { PRWatchJobRunner } from './pr-refresh-watch-jobs'
import { prRefreshRateLimitPausedUntil } from './pr-refresh-rate-limit-gate'
import {
  blockedWslDistroForPath,
  wslDistroForPath
} from '../../../wsl/filesystem/wsl-unc-access-gate'
import type { PRRefreshRetryState } from './pr-refresh-retry-state'
import type { PRRefreshVisibility } from './pr-refresh-visibility'
import { HostedPRReadJobs } from './hosted-pr-read-jobs'
import { PRRefreshQueueScheduler } from './pr-refresh-queue-scheduler'
import { deliverLocalPRRead } from './pr-refresh-local-delivery'
import { isRowWork, PRRefreshAdmission } from './pr-refresh-admission'

export type PRRefreshRegistrationCheck = (candidate: GitHubPRRefreshCandidate) => boolean

/** One start of an entry's read: the rows it answers and its claim on the request. */
type PRReadAttempt = {
  aliases: GitHubPRRefreshAlias[]
  requestSequence: number
  requestStartedAt: number
}

function isBackgroundWslRead({ reason, candidate }: PRRefreshQueueEntry): boolean {
  return (
    isBackground(reason) &&
    Boolean(wslDistroForPath(candidate.repoPath, candidate.localGitOptions?.wslDistro))
  )
}

/** When the host's GitHub quota lets this read start, or null for now. Not async: the drainer's
 *  own await is the only one. */
function readQuotaPause(entry: PRRefreshQueueEntry): Promise<number | null> {
  const checkRateLimit = () => prRefreshRateLimitPausedUntil(entry.candidate, true)
  return entry.hosted ? entry.hosted.prepared.withExecution(checkRateLimit) : checkRateLimit()
}

export class PRRefreshQueueDrainer {
  private draining = false
  private readonly rowGroup = new PRRefreshRowGroup(() => this.schedule())
  registrationCheck: PRRefreshRegistrationCheck | null = null
  readonly watchJobs: PRWatchJobRunner
  readonly hostedJobs: HostedPRReadJobs
  readonly scheduler: PRRefreshQueueScheduler
  private readonly admission: PRRefreshAdmission

  constructor(
    private readonly queue: PRRefreshQueue,
    private readonly pacing: PRRefreshPacing,
    private readonly visibility: PRRefreshVisibility,
    private readonly retry: PRRefreshRetryState,
    private readonly events: PRRefreshEventPublisher
  ) {
    this.watchJobs = new PRWatchJobRunner(queue, retry, this)
    this.scheduler = new PRRefreshQueueScheduler(
      queue,
      pacing,
      visibility,
      retry,
      events,
      this.watchJobs,
      () => this.drain()
    )
    this.admission = new PRRefreshAdmission(queue, pacing, visibility, retry, events, this)
    this.hostedJobs = new HostedPRReadJobs(
      queue,
      pacing,
      retry,
      () => this.schedule(),
      (candidate, outcome) => events.observe(candidate, outcome)
    )
  }

  schedule(delay = 0): void {
    this.scheduler.schedule(delay)
  }

  private async drain(): Promise<void> {
    if (this.draining) {
      return
    }
    this.draining = true
    try {
      for (;;) {
        // One selection per decision: pruning closed windows may leave no work at all.
        const ordered = this.rowGroup.startable(this.scheduler.ordered())
        let next = ordered[0]
        if (!next) {
          return
        }
        if (this.hostedJobs.completeFromCache(next)) {
          continue
        }
        const waitMs = next.dueAt - Date.now()
        if (waitMs > 0) {
          this.schedule(waitMs)
          return
        }

        let delay = this.pacing.entryDelay(next)
        if (delay > 0) {
          const runnable = ordered.find(
            (entry) => entry.dueAt <= Date.now() && this.pacing.entryDelay(entry) === 0
          )
          if (runnable && runnable.key !== next.key) {
            next = runnable
            delay = 0
          } else {
            this.scheduler.notePacingDelay(next)
            this.schedule(this.scheduler.nextWakeDelay(ordered))
            return
          }
        }

        const together = rowsToReadTogether(next, ordered, this.pacing.remainingBudget())
        await this.rowGroup.start(together.map((entry) => () => this.run(entry)))
      }
    } finally {
      this.draining = false
    }
  }

  /** Reads one dequeued entry through to its next plan. */
  private async run(next: PRRefreshQueueEntry): Promise<void> {
    this.queue.delete(next.key)
    if (this.hostedJobs.completeFromCache(next)) {
      return
    }
    const aliases = Array.from(next.aliases.values())
    const skippedReason = validateCandidate(next.candidate)
    if (skippedReason) {
      next.hosted?.finish(null)
      this.events.record('skipped', next.reason, skippedReason)
      this.events.broadcast({ aliases, reason: next.reason, status: 'skipped', skippedReason })
      return
    }
    if (
      !this.isWanted(next) ||
      // Gh/Git in a stopped distro's repo boots it; a queued refresh keeps the current status.
      (isBackgroundWslRead(next) &&
        (await blockedWslDistroForPath(
          next.candidate.repoPath,
          next.candidate.localGitOptions?.wslDistro
        )))
    ) {
      next.hosted?.finish(null)
      this.events.broadcast({
        aliases,
        reason: next.reason,
        status: 'skipped',
        skippedReason: 'fresh'
      })
      this.watchJobs.skipped(next)
      return
    }
    if (isRowWork(next) && this.answerFromFreshData(next, aliases)) {
      return
    }
    const attempt = this.beginAttempt(next, aliases)

    let joinedRead = next.hosted?.prepared.pending()
    if (isBackground(next.reason) && !joinedRead) {
      const pausedUntil = await readQuotaPause(next)
      if (!this.admitAfterQuota(next, pausedUntil, attempt.requestSequence)) {
        return
      }
    }

    if (await this.watchJobs.readHead(next)) {
      return
    }
    if (next.hosted) {
      next.hosted.running = true
    }
    const prepared =
      next.hosted?.prepared ??
      (await preparePRBranchRead(
        ...candidateReadRequest(next.candidate, next.reason, { watchPRKey: next.watch?.prKey })
      ))
    // Automatic work joins a read already running for its request; a user's action reads fresh.
    joinedRead ??= bypassesFreshnessDelay(next.reason) ? undefined : prepared.pending()
    // Nothing is awaited from this check to the provider start, so it sees current state.
    if (
      !next.hosted &&
      !this.admission.admitPreparedRead(
        next,
        prepared,
        attempt.requestSequence,
        attempt.requestStartedAt
      )
    ) {
      return
    }
    if (!next.watch && isBackground(next.reason) && !joinedRead) {
      this.admission.chargeBudget(next)
    }
    const settle: PRReadSettlement = (outcome, producer) =>
      this.settleRead(next, attempt, prepared, outcome, producer)
    const result = await (joinedRead ?? prepared.readResult(settle, Boolean(next.hosted)))
    this.finishAttempt(next, attempt, prepared, result)
  }

  /** Whether the entry's repository is still registered and, for a visible row, a window shows it. */
  private isWanted(entry: PRRefreshQueueEntry): boolean {
    return (
      (this.registrationCheck?.(entry.candidate) ?? true) &&
      (entry.reason !== 'visible' || this.visibility.has(entry.key))
    )
  }

  /** Answers a row whose cached data became fresh while it was queued; false when it must be read. */
  private answerFromFreshData(
    entry: PRRefreshQueueEntry,
    aliases: GitHubPRRefreshAlias[]
  ): boolean {
    const candidate = entry.candidate
    const fresh = freshQueuedPROutcome(candidate, entry.reason, entry.foreground)
    if (!fresh) {
      return false
    }
    this.events.broadcast({ aliases, reason: entry.reason, outcome: fresh })
    this.scheduler.scheduleVisibleFollowUp(
      entry.key,
      candidate,
      fresh,
      entry.priority,
      aliases,
      entry.windowId
    )
    return true
  }

  /** Claims the entry's request for this attempt and shows its rows as refreshing. */
  private beginAttempt(entry: PRRefreshQueueEntry, aliases: GitHubPRRefreshAlias[]): PRReadAttempt {
    const requestSequence = this.events.nextSequence()
    const requestStartedAt = Date.now()
    this.queue.noteRequestStarted(entry.key, requestSequence)
    if (!entry.hosted) {
      this.events.broadcast(
        { aliases, reason: entry.reason, status: 'in-flight', requestStartedAt },
        requestSequence
      )
    }
    return { aliases, requestSequence, requestStartedAt }
  }

  /** Whether a read may go on once its quota is known. */
  private admitAfterQuota(
    entry: PRRefreshQueueEntry,
    pausedUntil: number | null,
    requestSequence: number
  ): boolean {
    if (!this.queue.ownsRequest(entry.key, requestSequence)) {
      entry.hosted?.finish(null)
      return false
    }
    // A job retired or replaced while quota was checked never starts.
    const retired = this.hostedJobs.completeFromCache(entry)
    if (!this.admission.admitAfterQuota(entry, pausedUntil, retired, requestSequence)) {
      return false
    }
    // A watch's earlier-head read starts next; every other read is charged at its start.
    if (entry.watch) {
      this.admission.chargeBudget(entry)
    }
    return true
  }

  /** Records what the provider read returned, before anyone who waits for it continues. */
  private settleRead(
    entry: PRRefreshQueueEntry,
    { aliases, requestSequence }: PRReadAttempt,
    prepared: PreparedPRBranchRead,
    outcome: Parameters<PRReadSettlement>[0],
    producer: Parameters<PRReadSettlement>[1]
  ): ReturnType<PRReadSettlement> {
    if (!prepared.isCurrent()) {
      return outcome
    }
    // A host job's failure keeps its job's own finite lifetime, so it takes no retry claim.
    const settled = this.retry.settleProducerError(
      outcome,
      entry.key,
      entry.hosted
        ? { ...entry.candidate, isSelected: false }
        : this.visibility.candidate(entry.key, entry.candidate),
      prepared,
      this.queue,
      entry.hosted ? { retained: producer.retained } : producer,
      Boolean(entry.hosted) || this.visibility.has(entry.key),
      () => this.queue.ownsRequest(entry.key, requestSequence)
    )
    this.events.observe(entry.candidate, settled, aliases)
    // A host job's read also plans the visible row of the same request, under its own claim.
    const unretained = { ...producer, retained: false }
    if (entry.hosted) {
      completePRBranchRead(settled, unretained, prepared, entry.candidate)
    }
    return settled
  }

  /** Publishes a finished read and plans the next one, unless a newer request took over. */
  private finishAttempt(
    entry: PRRefreshQueueEntry,
    attempt: PRReadAttempt,
    prepared: PreparedPRBranchRead,
    result: PRBranchReadResult | null
  ): void {
    const { aliases, requestSequence, requestStartedAt } = attempt
    if (
      !result ||
      (entry.hosted &&
        (!entry.hosted.prepared.isCurrent() ||
          !entry.hosted.prepared.accepts(result.outcome) ||
          !this.queue.ownsRequest(entry.key, requestSequence)))
    ) {
      entry.hosted?.finish(null)
      return
    }
    const read = {
      ...entry,
      // A user's action or a validated return stays owed; automatic work follows the cadence.
      foreground: entry.foreground === true || bypassesFreshnessDelay(entry.reason),
      ...attempt
    }
    const owners = { queue: this.queue, events: this.events, scheduler: this.scheduler }
    const outcome =
      entry.hosted || entry.watch
        ? result.outcome
        : deliverLocalPRRead(owners, read, prepared, result)
    if (!outcome || !this.queue.ownsRequest(entry.key, requestSequence)) {
      return
    }
    const plannedRetryAt = this.retry.errorFollowUpAt(
      entry.key,
      this.visibility.candidate(entry.key, entry.candidate),
      outcome,
      !entry.hosted && this.visibility.has(entry.key)
    )
    const broadcastOutcome =
      plannedRetryAt === undefined ? outcome : this.retry.withErrorSchedule(outcome, plannedRetryAt)
    this.retry.noteManualGate(entry.key, broadcastOutcome)
    if (entry.hosted) {
      if (outcome.kind !== 'upstream-error') {
        this.retry.reset(entry.key)
      }
      entry.hosted.finish(broadcastOutcome)
      return
    }
    this.events.broadcast(
      { aliases, reason: entry.reason, outcome: broadcastOutcome, requestStartedAt },
      requestSequence
    )
    if (entry.watch) {
      this.watchJobs.afterOutcome(entry, outcome)
      return
    }
    this.scheduler.scheduleVisibleFollowUp(
      entry.key,
      entry.candidate,
      outcome,
      entry.priority,
      aliases,
      entry.windowId,
      { plannedRetryAt }
    )
  }
}
