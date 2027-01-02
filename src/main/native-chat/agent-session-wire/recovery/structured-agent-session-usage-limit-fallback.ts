// A chat whose owner lists fallback agents moves to the next one when its agent hits a usage limit.
import type { StructuredAgentSessionTargetSelection } from '#shared/agent-session/requests/structured-agent-session-send-mutation'
import {
  fallbackEntryKey,
  fallbackEntryTarget,
  isCurrentFallbackEntry
} from '#shared/bots/fallback/fallback-agent-entries'
import { AgentSessionPreDispatchError } from '../operations/structured-agent-session-operation-settlement'
import { RestartContinuationSupersededError } from './structured-agent-session-restart-continuation'
import {
  attemptIdentity,
  type HostUsageLimitCut
} from './structured-agent-session-usage-limit-chain'
import type {
  HostUnresponsiveCut,
  UnresponsiveCutTarget
} from '../../agent-session-journal/journal-sql-unresponsive-cut'
import type { UsageLimitColdCuts } from './structured-agent-session-usage-limit-cold-cuts'
import { runUsageLimitContinueSweep } from './structured-agent-session-usage-limit-sweep'
import { keepMovedModel, runsOnEntry } from './structured-agent-session-usage-limit-fallback-model'
import type { UsageLimitContinueDeps } from './structured-agent-session-usage-limit-continue-deps'
import { usageLimitContinueMutation } from './structured-agent-session-usage-limit-continue-message'
import {
  FALLBACK_MAX_ATTEMPTS,
  FALLBACK_RETRY_MS,
  scheduleUnresponsiveRetry
} from './structured-agent-session-unresponsive-retry'
import {
  hasNextFallbackAgent,
  isMovableCut
} from './structured-agent-session-usage-limit-fallback-cut'
import {
  pruneUsageLimitRestarts,
  reserveUsageLimitLaunch,
  type UsageLimitLaunchBudget,
  type UsageLimitRestart
} from './structured-agent-session-usage-limit-launch-budget'

/** Minutes a sent move waits on its agent switch before its chat is left as it is. */
const FALLBACK_SWITCH_RECHECKS = 10

export type UsageLimitFallbackAttempt = {
  identity: string
  count: number
  at: number
  sent?: true
  /** The sent move, which its agent switch may still refuse after the send was taken. */
  sentMove?: { clientMessageId: string; entry: string; agent: string; sameAgent?: true }
  /** Entries whose move this cut's host refused; the next attempt tries the one after them. */
  refused?: readonly string[]
}

/** 'none': this cut is not one to move on, so the usual continue applies. 'sent' or 'waiting':
 *  the move is made or in the making, and nothing else should send for this cut. */
export type UsageLimitFallbackOutcome = 'none' | 'sent' | 'waiting'

/** Reopens the attempt once its sent move was refused; null while that move may still be taken. */
async function reopenRefusedMove(args: {
  deps: UsageLimitContinueDeps
  attempts: Map<string, UsageLimitFallbackAttempt>
  id: string
  record: Parameters<typeof runsOnEntry>[0]
  prior: UsageLimitFallbackAttempt
}): Promise<UsageLimitFallbackAttempt | null> {
  const { deps, attempts, id, record, prior } = args
  const move = prior.sentMove
  // A committed switch took the move; one that stayed on its agent has no switch to tell by.
  if (
    !move ||
    (record.provider === move.agent && !move.sameAgent) ||
    !(await deps.moveRefused?.(id, move.clientMessageId))
  ) {
    return null
  }
  const reopened: UsageLimitFallbackAttempt = {
    identity: prior.identity,
    count: prior.count,
    at: prior.at,
    refused: [...(prior.refused ?? []), move.entry]
  }
  attempts.set(id, reopened)
  return reopened
}

export async function sendUsageLimitProviderFallback(args: {
  deps: UsageLimitContinueDeps
  cold: UsageLimitColdCuts
  attempts: Map<string, UsageLimitFallbackAttempt>
  id: string
  cut: HostUsageLimitCut & Pick<HostUnresponsiveCut, 'refusedSend' | 'refusedCarry'>
  /** Takes this pass's launch for the move and returns how to give it back; null leaves the
   *  chat for a later pass. */
  admit?: (id: string) => (() => void) | null
  /** Reads the cut again when the move is admitted; a usage-limit cut by default. */
  reread?: (
    id: string
  ) => Promise<
    (HostUsageLimitCut & Pick<HostUnresponsiveCut, 'refusedSend' | 'refusedCarry'>) | null
  >
}): Promise<UsageLimitFallbackOutcome> {
  const { deps, cold, attempts, id, cut } = args
  const fallback = deps.host.usageLimitProviderFallback
  const record = deps.host.store.getRecord(id)
  const identity = attemptIdentity(cut)
  if (!fallback || !record || !isMovableCut(deps, record, cut)) {
    // A hold such as workspace sleep can lift, so this cut's refused entries stay known.
    if (attempts.get(id)?.identity !== identity) {
      attempts.delete(id)
    }
    return 'none'
  }
  let prior = attempts.get(id)?.identity === identity ? attempts.get(id) : undefined
  if (prior?.sent) {
    const reopened = await reopenRefusedMove({ deps, attempts, id, record, prior })
    if (!reopened) {
      return 'waiting'
    }
    prior = reopened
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
  const to = fallback.candidates(record).find(
    (entry) =>
      !isCurrentFallbackEntry(entry, runsOn) &&
      // The limited turn can have run another model than the one the chat has saved.
      !(cut.model && isCurrentFallbackEntry(entry, { agent: runsOn.agent, model: cut.model })) &&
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
  let sentId: string | undefined
  // A move that surely did not go gives its launch back, as the usual continue's send does.
  const drop = (): void => {
    if (sentId) {
      fallback.abort(id, sentId)
    }
    release()
  }
  const attempt: UsageLimitFallbackAttempt = {
    identity,
    count: (prior?.count ?? 0) + 1,
    at: now,
    ...(refused.length ? { refused } : {})
  }
  const target: StructuredAgentSessionTargetSelection = fallbackEntryTarget(to)
  const sentMoveOf = (clientMessageId: string): UsageLimitFallbackAttempt['sentMove'] => ({
    clientMessageId,
    entry: fallbackEntryKey(to),
    agent: to.agent,
    ...(to.agent === record.provider ? { sameAgent: true as const } : {})
  })
  // Work the chat owes can hold a move for long: once the limit reset, the usual continue goes on.
  const superseded = (): UsageLimitFallbackOutcome => {
    if (prior) {
      attempts.set(id, prior)
    } else {
      attempts.delete(id)
    }
    return cut.resetsAt !== undefined && cut.resetsAt <= deps.now() ? 'none' : 'waiting'
  }
  try {
    const mutation = await usageLimitContinueMutation({
      sessionId: id,
      cut,
      at: now,
      expectedRuntimeFence: record.lease.runtimeFence,
      targetSelection: target,
      failedTurn: 'unresponsive' in cut
    })
    sentId = mutation.envelope.clientOperationId
    fallback.begin(id, to, sentId, runsOnEntry(record))
    const result = await deps.send({
      ...mutation,
      expectedContinuationLaunch: {
        runtimeFence: record.lease.runtimeFence,
        launchFence: record.launchedAccount?.fence
      },
      beforeRun: async () => {
        const read = args.reread ? await args.reread(id) : await cold.read(id)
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
      if (to.agent === record.provider) {
        await keepMovedModel(deps, id, to, record)
      }
      fallback.sent?.(record, mutation.envelope.clientOperationId)
      attempts.set(id, {
        ...attempt,
        sent: true,
        sentMove: sentMoveOf(sentId)
      })
      deps.publish(id)
      void deps.resumeStoppedGoal?.(id, mutation.envelope.clientOperationId)
      return 'sent'
    }
    drop()
    if (result.refusal.details?.reason === 'continuationSuperseded') {
      return superseded()
    }
    return failedAttempt(deps, attempts, id, {
      ...attempt,
      refused: [...refused, fallbackEntryKey(to)]
    })
  } catch (error) {
    if (error instanceof RestartContinuationSupersededError) {
      drop()
      return superseded()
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
    // An exception cannot prove the message was refused; never send it twice unless it reads so.
    attempts.set(id, {
      ...attempt,
      sent: true,
      ...(sentId ? { sentMove: sentMoveOf(sentId) } : {})
    })
    deps.publish(id)
    return 'waiting'
  }
}

function failedAttempt(
  deps: Pick<UsageLimitContinueDeps, 'publish'>,
  attempts: Map<string, UsageLimitFallbackAttempt>,
  id: string,
  attempt: UsageLimitFallbackAttempt
): UsageLimitFallbackOutcome {
  attempts.set(id, attempt)
  deps.publish(id)
  return attempt.count >= FALLBACK_MAX_ATTEMPTS ? 'none' : 'waiting'
}

/** Keeps each chat's fallback attempts for the sweep, which hands it the chats it is about to read. */
export class UsageLimitProviderFallbackRunner {
  private readonly attempts = new Map<string, UsageLimitFallbackAttempt>()
  /** Kept apart from usage-limit cuts, which the sweep clears for chats it reads none in. */
  private readonly unresponsiveAttempts = new Map<string, UsageLimitFallbackAttempt>()
  private readonly unresponsiveRetries = new Map<string, ReturnType<typeof setTimeout>>()
  /** Rechecks of each chat's sent move whose switch has not settled, so one that never does stops. */
  private readonly switchRechecks = new Map<string, number>()
  /** Calls still deciding a chat's move, so nothing reads it as ended meanwhile. */
  private readonly moving = new Set<{ id: string }>()
  /** Bumped by clear(), so a move still in flight then never installs a retry. */
  private generation = 0

  constructor(
    private readonly deps: UsageLimitContinueDeps,
    private readonly cold: UsageLimitColdCuts,
    private readonly activeCut: (
      id: string,
      read: HostUsageLimitCut | null
    ) => HostUsageLimitCut | null,
    private readonly restarts: Map<string, UsageLimitRestart>,
    /** A retried move came to its end: made, or given up. */
    private readonly retryEnded: (id: string) => void = () => {}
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
   *  send its agent never took, or whose turn Orca stopped as hung. A refused move, or a sent one
   *  whose agent switch has not committed, is checked again a minute later, since the sweep never
   *  reads these cuts. */
  async moveUnresponsive(
    id: string,
    target?: UnresponsiveCutTarget
  ): Promise<UsageLimitFallbackOutcome> {
    const call = { id }
    this.moving.add(call)
    try {
      return await this.moveUnresponsiveNow(id, target)
    } finally {
      this.moving.delete(call)
    }
  }

  /** Whether a failed or hung chat's move is being decided, or is to be tried again. */
  isMovingUnresponsive(id: string): boolean {
    return this.unresponsiveRetries.has(id) || [...this.moving].some((call) => call.id === id)
  }

  private async moveUnresponsiveNow(
    id: string,
    target?: UnresponsiveCutTarget
  ): Promise<UsageLimitFallbackOutcome> {
    const { deps, cold, restarts, unresponsiveAttempts: attempts, generation } = this
    const read = deps.readUnresponsiveCut
      ? (next: string) => deps.readUnresponsiveCut!(next, target)
      : undefined
    const sentMove = attempts.get(id)?.sentMove
    // This cut's own move lost its switch: the pending retry tries the next entry.
    if (
      target &&
      'refusedSend' in target &&
      target.refusedSend === sentMove?.clientMessageId &&
      deps.host.store.getRecord(id)?.provider !== sentMove.agent
    ) {
      return 'waiting'
    }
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
      admit: (next) => reserveUsageLimitLaunch(deps, restarts, { sent: 0 }, next, true)
    })
    // An accepted send can still lose its agent switch, so its move stays pending until it switches.
    if (
      (outcome === 'waiting' || outcome === 'sent') &&
      this.movePending(id, outcome) &&
      generation === this.generation
    ) {
      const current = () => generation === this.generation
      scheduleUnresponsiveRetry({
        retries: this.unresponsiveRetries,
        id,
        move: () => this.moveUnresponsive(id, target),
        current,
        ended: () => this.retryEnded(id),
        logger: deps.host.logger
      })
    }
    return outcome
  }

  /** Whether the chat's move is still to be made, or was sent and has not switched agents yet. */
  private movePending(id: string, outcome: UsageLimitFallbackOutcome): boolean {
    const attempt = this.unresponsiveAttempts.get(id)
    if (attempt?.sent !== true) {
      this.switchRechecks.delete(id)
      return true
    }
    const move = attempt.sentMove
    if (move === undefined || this.deps.host.store.getRecord(id)?.provider === move.agent) {
      this.switchRechecks.delete(id)
      return false
    }
    const rechecks = outcome === 'sent' ? 0 : (this.switchRechecks.get(id) ?? 0) + 1
    this.switchRechecks.set(id, rechecks)
    return rechecks < FALLBACK_SWITCH_RECHECKS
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

  clear(): void {
    this.generation += 1
    this.attempts.clear()
    this.unresponsiveAttempts.clear()
    this.unresponsiveRetries.forEach((retry) => clearTimeout(retry))
    this.unresponsiveRetries.clear()
    this.switchRechecks.clear()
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
    if (raw === 'unreadable') {
      return null
    }
    // A failed continue on a switched account stays out even where its quota reads as a plain limit.
    const cut = raw?.signedOut ? null : this.activeCut(id, raw)
    if (!cut) {
      // A move still being delivered hides its cut, which comes back if its agent refuses it.
      if (raw || !attempts.get(id)?.sent) {
        attempts.delete(id)
      }
      return null
    }
    const outcome = await sendUsageLimitProviderFallback({
      deps,
      cold,
      attempts,
      id,
      cut,
      // The move launches a new agent even while the old one still runs.
      admit: (next) => reserveUsageLimitLaunch(deps, restarts, budget, next, true)
    })
    return outcome === 'none' ? null : cut
  }
}
