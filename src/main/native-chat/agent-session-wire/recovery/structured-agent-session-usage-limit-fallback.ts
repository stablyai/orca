// A chat whose owner lists fallback agents moves to the next one when its agent hits a usage limit.
import type { StructuredAgentSessionTargetSelection } from '#shared/agent-session/requests/structured-agent-session-send-mutation'
import { fallbackEntryKey, fallbackEntryTarget } from '#shared/bots/fallback/fallback-agent-entries'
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
import { scheduleUnresponsiveRetry } from './structured-agent-session-unresponsive-retry'
import {
  isMovableCut,
  nextFallbackEntry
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

/** Minutes a sent move waits on its agent switch before its chat is left as it is. */
const FALLBACK_SWITCH_RECHECKS = 10

/** Reopens the attempt once its sent move was refused, or never reached the journal; null while
 *  that move may still be taken. */
async function reopenSentMove(args: {
  deps: UsageLimitContinueDeps
  fallback: NonNullable<UsageLimitContinueDeps['host']['usageLimitProviderFallback']>
  attempts: Map<string, UsageLimitFallbackAttempt>
  id: string
  record: Parameters<typeof runsOnEntry>[0]
  prior: UsageLimitFallbackAttempt
}): Promise<UsageLimitFallbackAttempt | null> {
  const { deps, fallback, attempts, id, record, prior } = args
  const move = prior.sentMove
  const unsent =
    !!move &&
    deps.now() >= prior.at + FALLBACK_RETRY_MS &&
    (await deps.moveSubmitted?.(id, move.clientMessageId)) === false
  // A committed switch took the move; one that stayed on its agent has no switch to tell by.
  if (
    !move ||
    (!unsent &&
      ((record.provider === move.agent && !move.sameAgent) ||
        !(await deps.moveRefused?.(id, move.clientMessageId))))
  ) {
    return null
  }
  if (unsent) {
    fallback.abort(id, move.clientMessageId)
  }
  const reopened: UsageLimitFallbackAttempt = {
    identity: prior.identity,
    count: prior.count,
    at: prior.at,
    // Its send never reached the journal, so nobody refused that entry.
    refused: unsent ? prior.refused : [...(prior.refused ?? []), move.entry]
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
  /** Where a sent move is noted, for a bot run that follows its chat's move. */
  moves?: UsageLimitFallbackMoves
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
    const reopened = await reopenSentMove({ deps, fallback, attempts, id, record, prior })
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
  const to = nextFallbackEntry(deps, record, cut, refused)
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
  const sentMoveOf = (
    clientMessageId: string
  ): NonNullable<UsageLimitFallbackAttempt['sentMove']> => ({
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
    fallback.begin(id, to, sentId, runsOnEntry(record), cut.turnItemId)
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
      const sentMove = sentMoveOf(sentId)
      args.moves?.note(id, cut.turnItemId, sentMove)
      attempts.set(id, { ...attempt, sent: true, sentMove })
      if (to.agent === record.provider) {
        await keepMovedModel(deps, id, to, record)
      }
      fallback.sent?.(record, mutation.envelope.clientOperationId)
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
    const sentMove = sentId === undefined ? undefined : sentMoveOf(sentId)
    if (sentMove) {
      args.moves?.note(id, cut.turnItemId, { ...sentMove, unconfirmed: true })
    }
    attempts.set(id, { ...attempt, sent: true, ...(sentMove ? { sentMove } : {}) })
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
  /** The turn each chat's latest unresponsive move answers, for a run that waits on that turn. */
  private readonly unresponsiveTurns = new Map<string, string>()
  /** Rechecks of each chat's sent move whose switch has not settled, so one that never does stops. */
  private readonly switchRechecks = new Map<string, number>()
  /** Calls still deciding a chat's move, so nothing reads it as ended meanwhile. */
  private readonly moving = new Set<{ id: string }>()
  /** Turns that end, or ended, in a way whose move is still to be decided. */
  private readonly expected = new Set<{ id: string; turnItemId: string }>()
  private readonly moves = new UsageLimitFallbackMoves()
  /** Chats told that a limit's move is due, so its end is told too. */
  private readonly awaited = new Set<string>()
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
    /** A move someone waits on came to its end: made, or given up. */
    private readonly moveEnded: (id: string) => void = () => {}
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

  /** Marks the turn's move as due before its end is saved, so a run on that turn waits for the
   *  decision. Returns how to end the mark once the move was made or ruled out. */
  expectMove(id: string, turnItemId: string): () => void {
    const mark = { id, turnItemId }
    this.expected.add(mark)
    return () => {
      if (this.expected.delete(mark)) {
        this.moveEnded(id)
      }
    }
  }

  /** Whether the turn's move is being decided or sent, or is to be tried again. */
  private isDeciding(id: string, turnItemId: string): boolean {
    return (
      (this.isMovingUnresponsive(id) && this.unresponsiveTurns.get(id) === turnItemId) ||
      [...this.expected].some((mark) => mark.id === id && mark.turnItemId === turnItemId)
    )
  }

  private async moveUnresponsiveNow(
    id: string,
    target?: UnresponsiveCutTarget
  ): Promise<UsageLimitFallbackOutcome> {
    const { deps, cold, restarts, unresponsiveAttempts: attempts, generation } = this
    const read = deps.readUnresponsiveCut
      ? (next: string) => deps.readUnresponsiveCut!(next, target)
      : undefined
    const ownMove =
      target && 'refusedSend' in target
        ? [attempts, this.attempts]
            .map((kept) => kept.get(id)?.sentMove)
            .find((move) => move?.clientMessageId === target.refusedSend)
        : undefined
    // This cut's own move lost its switch or its start: that cut's retry or sweep tries the next entry.
    if (
      ownMove &&
      (deps.host.store.getRecord(id)?.provider !== ownMove.agent ||
        (ownMove.sameAgent && (await deps.moveRefused?.(id, ownMove.clientMessageId))))
    ) {
      return 'waiting'
    }
    clearTimeout(this.unresponsiveRetries.get(id))
    this.unresponsiveRetries.delete(id)
    const cut = read && deps.host.usageLimitProviderFallback ? await read(id) : null
    if (!cut || !read) {
      attempts.delete(id)
      this.unresponsiveTurns.delete(id)
      return 'none'
    }
    this.unresponsiveTurns.set(id, cut.turnItemId)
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
    // An accepted send can still lose its agent switch, so its move stays pending until it switches.
    if (
      (outcome === 'waiting' || outcome === 'sent') &&
      (await this.movePending(id, outcome)) &&
      generation === this.generation
    ) {
      const current = () => generation === this.generation
      scheduleUnresponsiveRetry({
        retries: this.unresponsiveRetries,
        id,
        move: () => this.moveUnresponsive(id, target),
        current,
        ended: () => this.moveEnded(id),
        logger: deps.host.logger
      })
    }
    return outcome
  }

  /** Whether the chat's move is still to be made, or was sent and has not switched agents yet. */
  private async movePending(id: string, outcome: UsageLimitFallbackOutcome): Promise<boolean> {
    const attempt = this.unresponsiveAttempts.get(id)
    if (attempt?.sent !== true) {
      this.switchRechecks.delete(id)
      return true
    }
    const move = attempt.sentMove
    // A move that stays on its agent has no switch to tell by, only its send.
    const made =
      move === undefined ||
      (move.sameAgent
        ? await this.deps.moveTaken?.(id, move.clientMessageId)
        : this.deps.host.store.getRecord(id)?.provider === move.agent)
    if (made) {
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
    const record = this.deps.host.store.getRecord(id)
    return !!record && nextFallbackEntry(this.deps, record) !== undefined
  }

  /** Whether the limit, failure or hang that ended `turnItemId` moved the chat on, or still may. */
  async moveOf(id: string, turnItemId: string): Promise<UsageLimitFallbackMoveOf> {
    const { deps, cold, moves, activeCut, attempts } = this
    // Read on both sides: a move made while this reads may be missed by it, so it asks again.
    const deciding = this.isDeciding(id, turnItemId)
    const read = await usageLimitFallbackMoveOf({
      deps,
      cold,
      moves,
      activeCut,
      attempts,
      id,
      turnItemId
    })
    // That read never sees a failed turn's move to be tried again, nor one being sent right now.
    const move =
      read.kind === 'none' && (deciding || this.isDeciding(id, turnItemId))
        ? { kind: 'due' as const }
        : read
    if (move.kind === 'due') {
      this.awaited.add(id)
    }
    return move
  }

  clear(): void {
    this.generation += 1
    this.moves.clear()
    this.awaited.clear()
    this.expected.clear()
    this.attempts.clear()
    this.unresponsiveAttempts.clear()
    this.unresponsiveRetries.forEach((retry) => clearTimeout(retry))
    this.unresponsiveRetries.clear()
    this.unresponsiveTurns.clear()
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
        this.tellNoMove(id)
      }
      return null
    }
    // Its send hides the cut before the move is noted.
    const sending = { id, turnItemId: cut.turnItemId }
    this.expected.add(sending)
    const outcome = await sendUsageLimitProviderFallback({
      deps,
      cold,
      attempts,
      id,
      cut,
      moves: this.moves,
      // The move launches a new agent even while the old one still runs.
      admit: (next) => reserveUsageLimitLaunch(deps, restarts, budget, next, true)
    }).finally(() => this.expected.delete(sending))
    if (outcome === 'none') {
      this.tellNoMove(id)
      return null
    }
    return cut
  }

  private tellNoMove(id: string): void {
    if (this.awaited.delete(id)) {
      this.moveEnded(id)
    }
  }
}
