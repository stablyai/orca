// A bot automation run's turn: started before its prompt is sent, it ends when the run's own turn does.
import { randomUUID } from 'node:crypto'
import type { AgentJournalCursor } from '../../../shared/agent-session/journal/agent-session-journal-identity'
import type { AgentJournalTurnOutcome } from '../../../shared/agent-status/lifecycle/agent-turn-outcome'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission,
  AgentJournalTurnLifecycle
} from '../../../shared/agent-session/journal/agent-session-journal-types'
import { structuredAgentSessionTurnReply } from '../../../shared/agent-session/requests/structured-agent-session-turn-reply'
import {
  structuredAgentSessionTurnFailureDetail,
  structuredAgentSessionTurnFailureLine
} from '../../../shared/agent-session/requests/structured-agent-session-turn-failure'
import { inspectStructuredAgentSessionSendTurn } from '#shared/structured-agent-session-send-turn'
import { delayUnlessAborted } from '#shared/concurrency/abort-aware-delay'
import { sharedPromiseSettlementWaiters } from '#shared/concurrency/promise-settlement-waiters'
import {
  readAgentJournalTurn,
  readAgentJournalTurnOutcome
} from '../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import type { AgentSessionSubscribeEvent } from '../../../shared/agent-session/agent-session-wire'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { sameJournalCursor } from '../../native-chat/agent-session-journal/replay/journal-cursor'
import { createKeyedTrailingEdgeCoalescer } from '../../runtime/client/events/keyed-trailing-edge-coalescer'
import { observeStructuredSend } from '../../native-chat/agent-session-wire/delivery/structured-agent-session-send-observation'
import type { BackgroundRunPower } from '../automations/bot-background-run'
import { createBackgroundWait, resolveRunBackgroundWork } from './bot-run-background-work'
import { followCarriedSend } from './bot-run-send-follow'
import { chatClosedOnItsOwnTurn, watchChatClosingOnItsOwnTurn } from './bot-run-chat-own-close'

/** Why a run has no result of its own (result_unavailable). */
export type BotRunUnavailable =
  /** Its queued message left the queue before it went. */
  | 'removed'
  /** Its queued message was edited before it went, so the answer is to another prompt. */
  | 'edited'
  /** Another message went, or may have gone, into the turn that answered it. */
  | 'shared'
  /** No turn can be told as its own. */
  | 'unattributed'
  /** Its turn's end could not be read. */
  | 'unread'

export type BotTurnEnd =
  | {
      outcome: AgentJournalTurnOutcome
      message: string
      error?: string
      /** The provider's redacted words behind a failed turn. */
      providerDetail?: string
      /** Why the agent refused the prompt before any turn, such as a failed start. */
      refusal?: AgentJournalSubmission['rejection']
      /** True when the send was rejected before opening any turn. */
      refused?: true
      /** Run-owned background work outlasted the awake-time wait cap; settled with latest prose. */
      backgroundTimedOut?: true
      /** Its turn was cut before recording an outcome, as when its agent exits with Orca. */
      interrupted?: true
    }
  | { unavailable: BotRunUnavailable }

/** The message a run sent, which names the turn it started, and its body's fingerprint, which a
 *  queued card keeps until it is edited. */
export type BotRunSend = {
  sessionId: string
  clientMessageId: string
  fingerprint: string
}

export type BotTurnWatch = {
  /** Follows the prompt to its turn's end, updating send in place if the queue moves to a new Home. */
  next(send: BotRunSend): Promise<BotTurnEnd>
  dispose(): void
}

type BotTurnHost = Pick<
  StructuredAgentSessionHost,
  'subscribeTurnCompletions' | 'subscribe' | 'journalReads' | 'currentWork'
> & {
  reads?: Partial<
    Pick<StructuredAgentSessionHost['reads'], 'readBackgroundWork' | 'subscribeBackgroundWork'>
  >
}

/** Streaming changes the journal many times a second; the run re-reads it once it settles. */
const JOURNAL_WAKE = { flushMs: 300, maxWaitMs: 2_000 }

const unavailable = (reason: BotRunUnavailable): BotTurnEnd => ({ unavailable: reason })

type PlannedInputs = {
  itemId: string
  cursor: AgentJournalCursor
  others: Set<string>
  startedAt: number
}
type TurnRead =
  | BotTurnEnd
  | { waitingSince: AgentJournalCursor | undefined }
  | { planned: PlannedInputs; asking: boolean }
  | null

/** How the turn this send started ended. Null while it hasn't. */
async function readRunTurn(
  host: BotTurnHost,
  send: BotRunSend,
  signal: AbortSignal,
  waitForBackground: boolean,
  capExpired: boolean,
  prior?: PlannedInputs
): Promise<TurnRead> {
  const liveWork = () => host.reads?.readBackgroundWork?.(send.sessionId)
  // Work that ends during the journal read may open a follow-up turn that read missed.
  const liveBefore = waitForBackground ? liveWork() : undefined
  // Keep unsettled sends for attribution without decoding tool payloads.
  const observed = await observeStructuredSend(host, send, { withoutToolOutput: true }, { signal })
  const queued = observed.card !== null
  const { items } = observed.journal
  const placed = inspectStructuredAgentSessionSendTurn(observed.journal, send, prior?.others)
  if (prior && placed.kind !== 'turn' && placed.kind !== 'planned' && placed.kind !== 'shared') {
    return unavailable('shared')
  }
  let sent: { itemId: string; turn: AgentJournalTurnLifecycle }
  switch (placed.kind) {
    case 'unsent':
      return queued ? null : unavailable('removed')
    case 'edited':
      return unavailable('edited')
    case 'planned':
    case 'shared':
      // Its prompt is handled in that turn, so the run ends as it does; never with its answer.
      if (!placed.turn) {
        return unavailable('shared')
      }
      sent = placed.turn
      break
    case 'pending':
      return null
    case 'refused':
      return {
        outcome: 'failure',
        message: '',
        refused: true,
        ...(placed.rejection ? { refusal: placed.rejection } : {})
      }
    case 'none':
      return unavailable('unattributed')
    case 'turn':
      sent = placed
      break
  }
  if (prior) {
    if (observed.journal.cursor.epoch !== prior.cursor.epoch || sent.itemId !== prior.itemId) {
      return unavailable('shared')
    }
    prior.cursor = observed.journal.cursor
  }
  const shared = placed.kind !== 'turn'
  if (sent.turn.state === 'running') {
    return null
  }
  // Cut by its chat's close that it asked for: no verdict, and nothing of the chat left to wait on.
  const verdict = readAgentJournalTurnOutcome(sent.turn)
  const cut = !verdict && chatClosedOnItsOwnTurn(send)
  const outcome = cut ? 'success' : verdict
  if (outcome === 'success') {
    const asking = !cut && (await observed.asking(sent.itemId)) !== null
    // A question holds settlement, not the evidence tying these inputs to the run.
    if (!cut && placed.kind === 'planned') {
      return {
        asking,
        planned: {
          itemId: sent.itemId,
          cursor: observed.journal.cursor,
          others: new Set([...(prior?.others ?? []), ...placed.others]),
          startedAt: prior?.startedAt ?? performance.now()
        }
      }
    }
    if (asking) {
      return null
    }
    if (shared) {
      return unavailable('shared')
    }
  }
  if (!outcome) {
    return sent.turn.state === 'interrupted'
      ? { outcome: 'failure', message: '', interrupted: true }
      : unavailable('unread')
  }
  if (waitForBackground && !shared && !cut && outcome === 'success') {
    const live = [liveBefore, liveWork()]
    const closedItsChat = chatClosedOnItsOwnTurn(send)
    return resolveRunBackgroundWork(observed.journal, sent, live, capExpired, closedItsChat)
  }
  return runTurnResult(items, sent.itemId, outcome, shared)
}

function runTurnResult(
  items: readonly AgentJournalRenderItem[],
  itemId: string,
  outcome: AgentJournalTurnOutcome,
  shared: boolean
): BotTurnEnd {
  const reply = shared ? undefined : structuredAgentSessionTurnReply(items, itemId)
  return {
    outcome,
    message: (outcome === 'success' ? reply?.botProse : undefined) || reply?.prose || '',
    ...(outcome === 'failure'
      ? {
          error: structuredAgentSessionTurnFailureLine(items, itemId),
          providerDetail: structuredAgentSessionTurnFailureDetail(items, itemId)
        }
      : {})
  }
}

function batchWorkSignature(
  fields: Pick<
    Extract<AgentSessionSubscribeEvent, { type: 'batch' }>,
    'latestTurn' | 'actionablePromptIds' | 'working'
  >
): string | undefined {
  if (
    fields.latestTurn === undefined &&
    fields.actionablePromptIds === undefined &&
    fields.working === undefined
  ) {
    return undefined
  }
  return JSON.stringify([
    fields.latestTurn ?? null,
    fields.actionablePromptIds ?? null,
    fields.working ?? null
  ])
}

/** Output-only batches with unchanged turn/prompt state cannot change a send's placement or end. */
function batchChangesTurnEvidence(
  event: Extract<AgentSessionSubscribeEvent, { type: 'batch' }>,
  workChanged: boolean
): boolean {
  if (!event.batch || event.queuedMessages !== undefined || workChanged) {
    return true
  }
  const { items, submissions, removedItemIds } = event.batch
  return (
    Boolean(submissions?.length) ||
    Boolean(removedItemIds?.length) ||
    items.some(({ body }) =>
      body.kind === 'message'
        ? body.role === 'user'
        : body.kind === 'approval' ||
          body.kind === 'question' ||
          readAgentJournalTurn(body) !== null
    )
  )
}

type WatchOptions = {
  waitForBackgroundWork?: boolean
  power?: Pick<BackgroundRunPower, 'awakeNow'>
  backgroundWaitLimitMs?: number
}

/** Started before the prompt is sent, so a turn that ends before its session id is known still
 *  counts. The run re-reads its turn at each turn end and journal change in its session: in a busy
 *  Chat other turns end first, and a turn end is announced only once no queued send is owed. */
export function watchBotTurnEnds(host: BotTurnHost, options?: WatchOptions): BotTurnWatch {
  return followCarriedSend(host, () => watchSession(host, options))
}

function createTurnRecheck(
  signal: AbortSignal,
  journal: { seen: () => number; wait: () => Promise<void>; wake: () => void; flush: () => void }
) {
  let rechecking = false
  // Share one budget across checks, excluding normal question and background waits.
  let remainingMs = JOURNAL_WAKE.maxWaitMs
  const bounded = async (check: () => Promise<TurnRead>): Promise<TurnRead> => {
    if (remainingMs < 1) {
      return unavailable('shared')
    }
    const start = performance.now()
    rechecking = true
    try {
      return await sharedPromiseSettlementWaiters(check()).wait({
        signal,
        timeoutMs: remainingMs
      })
    } catch {
      return unavailable('shared')
    } finally {
      rechecking = false
      remainingMs -= performance.now() - start
    }
  }
  // One early read on evidence, then one at the normal journal flush boundary even without a hint.
  let readEarly = false
  const recheck = async (
    before: number,
    elapsed: number,
    read: () => Promise<TurnRead>,
    raced: (end: TurnRead) => boolean
  ): Promise<TurnRead> => {
    remainingMs = Math.min(remainingMs, JOURNAL_WAKE.maxWaitMs - elapsed)
    journal.flush()
    let due = false
    const timer = setTimeout(() => {
      due = true
      journal.wake()
    }, JOURNAL_WAKE.flushMs - elapsed)
    const settle = async () => {
      while (!signal.aborted && !due && (readEarly || journal.seen() === before)) {
        await journal.wait()
      }
      if (!signal.aborted && !due) {
        readEarly = true
        const next = await read()
        if (!next || (!('planned' in next) && !raced(next))) {
          return next
        }
        while (!signal.aborted && !due) {
          await journal.wait()
        }
      }
      return signal.aborted ? null : read()
    }
    try {
      return await bounded(settle)
    } finally {
      clearTimeout(timer)
    }
  }
  const sampleHead = (attempt: number, sample: () => Promise<TurnRead>) =>
    bounded(async () => {
      // Retry a raced sample immediately, then coalesce a storm within the same budget.
      if (attempt > 1) {
        await delayUnlessAborted(JOURNAL_WAKE.flushMs, signal)
      }
      return signal.aborted ? null : sample()
    })
  return { active: () => rechecking, recheck, bounded, sampleHead }
}

function watchSession(host: BotTurnHost, options?: WatchOptions): BotTurnWatch {
  const waitForBackground = options?.waitForBackgroundWork === true
  const bgLimitMs = options?.backgroundWaitLimitMs ?? 30 * 60 * 1000
  const turnEnds = new Map<string, number>()
  const abort = new AbortController()
  let ended = false
  let wake = (): void => {}
  let disposeJournal = (): void => {}
  const stopped = () => new Error('Orca stopped watching this run before it reported completion.')
  const unsubscribeCompletions = host.subscribeTurnCompletions({
    id: `bot-run:${randomUUID()}`,
    emit: (event) => {
      if (event.type === 'end') {
        ended = true
        abort.abort(stopped())
        disposeJournal()
      } else if (event.type === 'completion') {
        const { sessionId } = event.completion
        turnEnds.set(sessionId, (turnEnds.get(sessionId) ?? 0) + 1)
      } else {
        return
      }
      wake()
    }
  })
  const dispose = (): void => {
    ended = true
    abort.abort(stopped())
    turnEnds.clear()
    disposeJournal()
    wake()
    unsubscribeCompletions()
  }
  return {
    dispose,
    next: async (send) => {
      if (ended) {
        throw stopped()
      }
      watchChatClosingOnItsOwnTurn(send, abort.signal)
      let changes = 0
      let lastWorkSignature: string | undefined
      const changed = () => {
        changes += 1
        wake()
      }
      const journalChanged = createKeyedTrailingEdgeCoalescer(changed, JOURNAL_WAKE)
      const seen = () => (turnEnds.get(send.sessionId) ?? 0) + changes
      const wait = () => new Promise<void>((resolve) => (wake = resolve))
      const checks = createTurnRecheck(abort.signal, {
        seen,
        wait,
        wake: () => wake(),
        flush: () => journalChanged.flush(send.sessionId)
      })
      const scheduleRead = () =>
        checks.active() ? changed() : journalChanged.schedule(send.sessionId)
      const bgWait = createBackgroundWait(host.reads?.subscribeBackgroundWork, send.sessionId, {
        enabled: waitForBackground,
        limitMs: bgLimitMs,
        power: options?.power,
        onClear: (waiting) => !ended && ((changes += 1), waiting && wake()),
        onExpire: () => !ended && ((changes += 1), wake())
      })
      disposeJournal = () => (journalChanged.dispose(), bgWait.stop())
      // Without it the run still wakes at turn ends.
      const unsubscribe = await host
        .subscribe({
          id: `bot-run:${randomUUID()}`,
          sessionId: send.sessionId,
          emit: (event) => {
            if (ended) {
              return
            }
            if (event.type === 'snapshot' || event.type === 'reset') {
              lastWorkSignature = event.page ? batchWorkSignature(event.page) : undefined
              scheduleRead()
              return
            }
            if (event.type === 'batch') {
              const signature = batchWorkSignature(event)
              const workChanged = signature !== undefined && signature !== lastWorkSignature
              if (signature !== undefined) {
                lastWorkSignature = signature
              }
              if (batchChangesTurnEvidence(event, workChanged)) {
                scheduleRead()
              }
            }
          }
        })
        .catch(() => () => {})
      disposeJournal = () => {
        disposeJournal = () => {}
        journalChanged.dispose()
        bgWait.stop()
        unsubscribe()
      }
      let prior: PlannedInputs | undefined
      let readAt = 0
      let workAt = 0
      const read = async (): Promise<TurnRead> => {
        readAt = seen()
        workAt = changes
        const end = await readRunTurn(
          host,
          send,
          abort.signal,
          waitForBackground,
          bgWait.expired(),
          prior
        ).catch(() => unavailable(checks.active() ? 'shared' : 'unread'))
        if (end && 'planned' in end) {
          prior = end.planned
          if (end.asking) {
            return null
          }
        }
        return end
      }
      const success = (end: TurnRead) => end && 'outcome' in end && end.outcome === 'success'
      const raced = (end: TurnRead) => {
        if (!prior || !end || (!('planned' in end) && !success(end))) {
          return false
        }
        journalChanged.flush(send.sessionId)
        return readAt !== seen()
      }
      const verifyAnswer = (answer: TurnRead, attempt: number) =>
        checks.sampleHead(attempt, async () => {
          // Live work can change without a journal write. Only completion hints can use the cursor.
          if (workAt !== changes) {
            return read()
          }
          const reads = await host.journalReads(send.sessionId)
          readAt = seen()
          return !ended && prior && sameJournalCursor(prior.cursor, await reads.cursor())
            ? answer
            : unavailable('shared')
        })
      let retriedPrompt = false
      try {
        while (!ended) {
          const before = seen()
          // A journal that can't be read can't tell which turn was the run's.
          let end = await read()
          if (end && 'planned' in end && !ended) {
            const elapsed = performance.now() - end.planned.startedAt
            if (elapsed < JOURNAL_WAKE.flushMs) {
              end = await checks.recheck(before, elapsed, read, raced)
            }
          }
          // Keep the original turn pinned through the last live-work read, even after a wait.
          if (!ended && raced(end)) {
            end = await checks.bounded(read)
            const beforeHead = changes
            let attempt = 0
            while (!ended && success(end) && raced(end)) {
              end = await verifyAnswer(end, attempt++)
              if (changes !== beforeHead) {
                end = unavailable('shared')
              }
            }
          }
          if (ended) {
            throw stopped()
          }
          if (end && ('planned' in end || raced(end))) {
            return unavailable('shared')
          } else if (end && 'waitingSince' in end) {
            bgWait.arm(end.waitingSince)
          } else if (end) {
            return end
          }
          const paused = !end && prior
          let since = paused ? readAt : before
          let retry: ReturnType<typeof setTimeout> | undefined
          if (paused && since !== seen()) {
            // Recheck a missed clear immediately, but don't spin on a prompt replaying its completion.
            if (!retriedPrompt) {
              retriedPrompt = true
              continue
            }
            since = seen()
            const left = JOURNAL_WAKE.flushMs - (performance.now() - paused.startedAt)
            retry = setTimeout(changed, left > 0 ? left : JOURNAL_WAKE.flushMs)
          }
          retriedPrompt = false
          try {
            while (!ended && seen() === since) {
              await wait()
            }
          } finally {
            clearTimeout(retry)
          }
        }
        throw stopped()
      } finally {
        dispose()
      }
    }
  }
}
