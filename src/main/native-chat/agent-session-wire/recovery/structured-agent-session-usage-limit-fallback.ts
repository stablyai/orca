// A chat whose owner lists fallback agents moves to the next one when its agent hits a usage limit.
import type { StructuredAgentSessionTargetSelection } from '#shared/agent-session/requests/structured-agent-session-send-mutation'
import {
  fallbackEntryKey,
  fallbackEntryTarget,
  isCurrentFallbackEntry
} from '#shared/settings/fallback-agent-entries'
import { AgentSessionPreDispatchError } from '../operations/structured-agent-session-operation-settlement'
import { RestartContinuationSupersededError } from './structured-agent-session-restart-continuation'
import {
  attemptIdentity,
  type HostUsageLimitCut
} from './structured-agent-session-usage-limit-chain'
import type { UnresponsiveCutTarget } from '../../agent-session-journal/journal-sql-unresponsive-cut'
import type { UsageLimitColdCuts } from './structured-agent-session-usage-limit-cold-cuts'
import { runUsageLimitContinueSweep } from './structured-agent-session-usage-limit-sweep'
import { keepMovedModel, runsOnEntry } from './structured-agent-session-usage-limit-fallback-model'
import type { UsageLimitContinueDeps } from './structured-agent-session-usage-limit-continue-deps'
import { usageLimitContinueMutation } from './structured-agent-session-usage-limit-continue-message'
import { scheduleUnresponsiveRetry } from './structured-agent-session-unresponsive-retry'
import {
  hasNextFallbackAgent,
  isMovableCut
} from './structured-agent-session-usage-limit-fallback-cut'
import {
  failedAttempt,
  FALLBACK_MAX_ATTEMPTS,
  FALLBACK_RETRY_MS,
  usageLimitFallbackMoveOf,
  UsageLimitFallbackMoves,
  type UsageLimitFallbackAttempt,
  type UsageLimitFallbackMoveOf,
  type UsageLimitFallbackOutcome
} from './structured-agent-session-usage-limit-fallback-move-of'
import {
  pruneUsageLimitRestarts,
  reserveUsageLimitLaunch,
  type UsageLimitLaunchBudget,
  type UsageLimitRestart
} from './structured-agent-session-usage-limit-launch-budget'

export async function sendUsageLimitProviderFallback(args: {
  deps: UsageLimitContinueDeps
  cold: UsageLimitColdCuts
  attempts: Map<string, UsageLimitFallbackAttempt>
  id: string
  cut: HostUsageLimitCut & { refusedSend?: string }
  /** Takes this pass's launch for the move and returns how to give it back; null leaves the
   *  chat for a later pass. */
  admit?: (id: string) => (() => void) | null
  /** Where a sent move is noted, for a bot run that follows its chat's move. */
  moves?: UsageLimitFallbackMoves
  /** Reads the cut again when the move is admitted; a usage-limit cut by default. */
  reread?: (id: string) => Promise<(HostUsageLimitCut & { refusedSend?: string }) | null>
}): Promise<UsageLimitFallbackOutcome> {
  const { deps, cold, attempts, id, cut } = args
  const fallback = deps.host.usageLimitProviderFallback
  const record = deps.host.store.getRecord(id)
  if (!fallback || !record || !isMovableCut(deps, record, cut)) {
    attempts.delete(id)
    return 'none'
  }
  const identity = attemptIdentity(cut)
  const prior = attempts.get(id)?.identity === identity ? attempts.get(id) : undefined
  if (prior?.sent) {
    return 'waiting'
  }
  const now = deps.now()
  if (prior && prior.count >= FALLBACK_MAX_ATTEMPTS) {
    return 'none'
  }
  if (prior && now < prior.at + FALLBACK_RETRY_MS) {
    return 'waiting'
  }
  const refused = prior?.refused ?? []
  const runsOn = runsOnEntry(record)
  const to = fallback
    .candidates(record)
    .find(
      (entry) =>
        !isCurrentFallbackEntry(entry, runsOn) &&
        !refused.includes(fallbackEntryKey(entry)) &&
        deps.canSwitchTo?.(record, entry.agent) !== false
    )
  if (!to) {
    // Kept once anything was refused, so a later pass does not start the list over.
    if (!prior) {
      attempts.delete(id)
    }
    return 'none'
  }
  // A stopped distro is not started for a move either; a later pass asks again.
  if (await deps.distroAsleep?.(id)) {
    return 'waiting'
  }
  const release = args.admit ? args.admit(id) : () => {}
  if (!release) {
    return 'waiting'
  }
  // A move that surely did not go gives its launch back, as the usual continue's send does.
  const drop = (): void => {
    fallback.abort(id)
    release()
  }
  const attempt: UsageLimitFallbackAttempt = {
    identity,
    count: (prior?.count ?? 0) + 1,
    at: now,
    ...(refused.length ? { refused } : {})
  }
  const target: StructuredAgentSessionTargetSelection = fallbackEntryTarget(to)
  try {
    const mutation = await usageLimitContinueMutation({
      sessionId: id,
      cut,
      at: now,
      expectedRuntimeFence: record.lease.runtimeFence,
      targetSelection: target,
      failedTurn: 'unresponsive' in cut
    })
    fallback.begin(id, to, mutation.envelope.clientOperationId, runsOnEntry(record))
    const result = await deps.send({
      ...mutation,
      expectedContinuationLaunch: {
        runtimeFence: record.lease.runtimeFence,
        launchFence: record.launchedAccount?.fence
      },
      beforeRun: async () => {
        const read = await (args.reread ? args.reread(id) : cold.read(id)).catch(() => {
          // Nothing was admitted yet, so the move stays retryable.
          throw new AgentSessionPreDispatchError('usageLimitFallbackReadFailed')
        })
        const current = deps.host.store.getRecord(id)
        if (
          !read ||
          attemptIdentity(read) !== identity ||
          !current ||
          !isMovableCut(deps, current, read) ||
          !fallback
            .candidates(current)
            .some((entry) => fallbackEntryKey(entry) === fallbackEntryKey(to))
        ) {
          throw new RestartContinuationSupersededError()
        }
      }
    })
    if (result.ok) {
      // Noted before the model is kept, as the moved turn can start while that write is pending.
      args.moves?.note(id, cut.turnItemId, mutation.envelope.clientOperationId)
      attempts.set(id, { ...attempt, sent: true })
      if (to.agent === record.provider) {
        await keepMovedModel(deps, id, to, record.options)
      }
      fallback.sent?.(record, mutation.envelope.clientOperationId)
      deps.publish(id)
      void deps.resumeStoppedGoal?.(id, mutation.envelope.clientOperationId)
      return 'sent'
    }
    drop()
    if (result.refusal.details?.reason === 'continuationSuperseded') {
      attempts.delete(id)
      return 'waiting'
    }
    return failedAttempt(deps, attempts, id, {
      ...attempt,
      refused: [...refused, fallbackEntryKey(to)]
    })
  } catch (error) {
    if (error instanceof RestartContinuationSupersededError) {
      drop()
      attempts.delete(id)
      return 'waiting'
    }
    deps.host.logger.warn('usage-limit fallback could not be confirmed', {
      scope: 'usage-limit-continue',
      sessionId: id,
      error
    })
    if (error instanceof AgentSessionPreDispatchError) {
      drop()
      return failedAttempt(deps, attempts, id, attempt)
    }
    // An exception cannot prove the message was refused; never send it twice.
    attempts.set(id, { ...attempt, sent: true })
    deps.publish(id)
    return 'waiting'
  }
}

/** Keeps each chat's fallback attempts for the sweep, which hands it the chats it is about to read. */
export class UsageLimitProviderFallbackRunner {
  private readonly attempts = new Map<string, UsageLimitFallbackAttempt>()
  /** Kept apart from usage-limit cuts, which the sweep clears for chats it reads none in. */
  private readonly unresponsiveAttempts = new Map<string, UsageLimitFallbackAttempt>()
  private readonly unresponsiveRetries = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly moves = new UsageLimitFallbackMoves()
  /** Bumped by clear(), so a move still in flight then never installs a retry. */
  private generation = 0

  constructor(
    private readonly deps: UsageLimitContinueDeps,
    private readonly cold: UsageLimitColdCuts,
    private readonly activeCut: (
      id: string,
      read: HostUsageLimitCut | null
    ) => HostUsageLimitCut | null,
    private readonly restarts: Map<string, UsageLimitRestart>
  ) {}

  /** One sweep pass: moves the chats a limit lets go and hands the rest, with the launch budget
   *  the moves spent, to the usual continue. */
  async sweep(args: Omit<Parameters<typeof runUsageLimitContinueSweep>[0], 'budget' | 'restarts'>) {
    const budget = { sent: 0 }
    const candidates = await this.remaining(args.candidates, args.onSwept, budget, (id, cut) => {
      args.noteLimitReached?.(id, cut)
      args.noteLimitedCut(id, cut)
    })
    return runUsageLimitContinueSweep({ ...args, restarts: this.restarts, candidates, budget })
  }

  /** The chats the usual continue still decides: those whose limit did not move them. A move
   *  spends the same per-pass `budget` and restart slots as the usual continue. */
  async remaining(
    candidates: Iterable<string>,
    onSwept?: (id: string) => void,
    budget: UsageLimitLaunchBudget = { sent: 0 },
    moved?: (id: string, cut: HostUsageLimitCut) => void
  ): Promise<string[]> {
    const rest: string[] = []
    pruneUsageLimitRestarts(this.deps, this.restarts, this.deps.now())
    for (const id of candidates) {
      const cut = await this.moveIfLimited(id, budget)
      if (cut) {
        onSwept?.(id)
        moved?.(id, cut)
      } else {
        rest.push(id)
      }
    }
    return rest
  }

  /** A chat whose agent could not start, ended mid-turn or lost its provider makes the same move a
   *  usage limit makes: same order, attempts, refusals and launch slots. So does one whose `target`
   *  send its agent never took, or whose turn Orca stopped as hung. A refused move is tried again a
   *  minute later, since the sweep never reads these cuts. */
  async moveUnresponsive(
    id: string,
    target?: UnresponsiveCutTarget
  ): Promise<UsageLimitFallbackOutcome> {
    const { deps, cold, restarts, unresponsiveAttempts: attempts, generation } = this
    const read = deps.readUnresponsiveCut
      ? (next: string) => deps.readUnresponsiveCut!(next, target)
      : undefined
    clearTimeout(this.unresponsiveRetries.get(id))
    this.unresponsiveRetries.delete(id)
    const cut = read && deps.host.usageLimitProviderFallback ? await read(id) : null
    if (!cut || !read) {
      attempts.delete(id)
      return 'none'
    }
    pruneUsageLimitRestarts(deps, restarts, deps.now())
    const outcome = await sendUsageLimitProviderFallback({
      deps,
      cold,
      attempts,
      id,
      cut,
      reread: read,
      moves: this.moves,
      admit: (next) => reserveUsageLimitLaunch(deps, restarts, { sent: 0 }, next, true)
    })
    if (
      outcome === 'waiting' &&
      attempts.get(id)?.sent !== true &&
      generation === this.generation
    ) {
      const move = () => this.moveUnresponsive(id, target)
      const current = () => generation === this.generation
      scheduleUnresponsiveRetry(this.unresponsiveRetries, id, move, current, deps.host.logger)
    }
    return outcome
  }

  /** Whether Orca may stop the chat's hung turn `turnItemId`: it has an agent to move to, and no
   *  person picked the turn's agent, which would keep the move from happening once it stopped. */
  async mayStopHungTurn(id: string, turnItemId: string): Promise<boolean> {
    const read = this.hasNextAgent(id) ? this.deps.readUnresponsiveCut : undefined
    const cut = await read?.(id, { hungTurn: turnItemId, running: true })
    return !!cut && cut.explicitPick !== true
  }

  /** Whether the chat has an agent it could move to now: a hung turn is stopped only then. */
  hasNextAgent(id: string): boolean {
    return hasNextFallbackAgent(this.deps, id)
  }

  /** Whether the usage limit that ended `turnItemId` moved the chat on, or still may. */
  moveOf(id: string, turnItemId: string): Promise<UsageLimitFallbackMoveOf> {
    const { deps, cold, moves, activeCut, attempts } = this
    return usageLimitFallbackMoveOf({ deps, cold, moves, activeCut, attempts, id, turnItemId })
  }

  clear(): void {
    this.generation += 1
    this.moves.clear()
    this.attempts.clear()
    this.unresponsiveAttempts.clear()
    this.unresponsiveRetries.forEach((retry) => clearTimeout(retry))
    this.unresponsiveRetries.clear()
  }

  private async moveIfLimited(
    id: string,
    budget: UsageLimitLaunchBudget
  ): Promise<HostUsageLimitCut | null> {
    const { deps, cold, attempts, restarts } = this
    if (!deps.host.usageLimitProviderFallback || (!deps.sessions.has(id) && !cold.has(id))) {
      return null
    }
    const raw = await cold.readForSweep(id)
    // A failed continue on a switched account stays out even where its quota reads as a plain limit.
    const cut = raw === 'unreadable' || raw?.signedOut ? null : this.activeCut(id, raw)
    if (!cut) {
      attempts.delete(id)
      return null
    }
    const outcome = await sendUsageLimitProviderFallback({
      deps,
      cold,
      attempts,
      id,
      cut,
      moves: this.moves,
      // The move launches a new agent even while the old one still runs.
      admit: (next) => reserveUsageLimitLaunch(deps, restarts, budget, next, true)
    })
    return outcome === 'none' ? null : cut
  }
}
