// A bot automation run's turn: started before its prompt is sent, it ends when the run's own turn does.
import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import { randomUUID } from 'node:crypto'
import type { AgentJournalTurnOutcome } from '#shared/agent-status/lifecycle/agent-turn-outcome'
import type { AutomationClaudeChatTurn } from '#shared/backend/backend-service-constants'
import { claudeUsageTurn } from '../../automations/observation/claude-automation-usage-turn'
import { readAgentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import type {
  AgentJournalSubmission,
  AgentJournalTurnLifecycle
} from '#shared/agent-session/journal/agent-session-journal-types'
import { rootAssistantProseWithPages } from '#shared/agent-session/requests/structured-agent-session-assistant-prose'
import {
  structuredAgentSessionTurnFailureDetail,
  structuredAgentSessionTurnFailureLine
} from '#shared/agent-session/requests/structured-agent-session-turn-failure'
import { structuredAgentSessionSendTurn } from '#shared/structured-agent-session-send-turn'
import { readAgentJournalTurnOutcome } from '#shared/agent-session/lifecycle/records/agent-session-turn-record'
import { isBotGroupMemberSession } from '#shared/bots/groups/bot-group'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { createKeyedTrailingEdgeCoalescer } from '../../runtime/client/events/keyed-trailing-edge-coalescer'
import { observeStructuredSend } from '../../native-chat/agent-session-wire/delivery/structured-agent-session-send-observation'
import type { BackgroundRunPower } from '../automations/bot-background-run'
import {
  createBackgroundWait,
  pagesBeside,
  crashedWakeTurn,
  resolveRunBackgroundWork,
  runTurnMessage,
  type BackgroundWaitScope
} from './bot-run-background-work'
import {
  createLimitFollower,
  sendTakenBack,
  type LimitContinuationHost,
  type LimitFollowKind
} from '../../automations/observation/limit-continuation'
import { followCarriedSend } from './bot-run-send-follow'
import { chatClosedOnItsOwnTurn, watchChatClosingOnItsOwnTurn } from './bot-run-chat-own-close'
import { batchChangesTurnEvidence, batchWorkSignature } from '../bot-run-turn-evidence'
import {
  createRunFallbackWait,
  runFallbackMove,
  type RunFallbackHost
} from '../bot-run-fallback-follow'

/** Why a run has no result of its own (result_unavailable). */
export type BotRunUnavailable =
  /** Its queued message left the queue before it went. */
  | 'removed'
  /** Group Stop returned its unsent message to the queue. */
  | 'stopped'
  /** Its queued message was edited before it went, so the answer is to another prompt. */
  | 'edited'
  /** Another message went, or may have gone, into the turn that answered it. */
  | 'shared'
  /** No turn can be told as its own. */
  | 'unattributed'
  /** Its turn's end could not be read. */
  | 'unread'

export type BotTurnEnd = {
  followedLimit?: LimitFollowKind
  gaveUpWait?: true
  claudeChatTurn?: AutomationClaudeChatTurn
  /** A fallback move took the run to another agent. */
  changedAgent?: true
} & (
  | {
      outcome: AgentJournalTurnOutcome
      turnItemId?: string
      shared?: boolean
      message: string
      /** The answer with its visual directives, for a place that draws the run's pages. */
      messageWithPages?: string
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
)

/** The message a run sent, which names the turn it started, and its body's fingerprint, which a
 *  queued card keeps until it is edited. */
export type BotRunSend = {
  sessionId: string
  clientMessageId: string
  fingerprint: string
}

export type BotTurnWatch = {
  /** Follows the prompt to its turn's end, updating send in place if the queue moves to a new Home. */
  next(send: BotRunSend, includeClaudeUsage?: true): Promise<BotTurnEnd>
  dispose(): void
}

type BotTurnHost = Pick<
  StructuredAgentSessionHost,
  'subscribeTurnCompletions' | 'subscribe' | 'journalReads' | 'currentWork'
> &
  RunFallbackHost & {
    reads?: Partial<
      Pick<StructuredAgentSessionHost['reads'], 'readBackgroundWork' | 'subscribeBackgroundWork'>
    >
  }

/** Streaming changes the journal many times a second; the run re-reads it once it settles. */
const JOURNAL_WAKE = { flushMs: 300, maxWaitMs: 2_000 }

const unavailable = (reason: BotRunUnavailable): BotTurnEnd => ({ unavailable: reason })

/** A returned card waits for a person to send it again, but a stopped group turn never runs. */
function unsentRunEnd(
  send: BotRunSend,
  card: Awaited<ReturnType<typeof observeStructuredSend>>['card']
): BotTurnEnd | null {
  if (!card) {
    return unavailable('removed')
  }
  if (card.state !== 'returned' || !isBotGroupMemberSession(send.sessionId)) {
    return null
  }
  const rejection = readAgentSessionFailureFact(card.returnedRejection)
  return rejection?.kind === 'cancelled' && rejection.neverReachedAgent === true
    ? unavailable('stopped')
    : null
}

/** How the turn this send started ended. Null while it hasn't. */
async function readRunTurn(
  host: BotTurnHost,
  send: BotRunSend,
  signal: AbortSignal,
  waitForBackground: boolean,
  capExpired: boolean,
  undecidedIn: string | undefined,
  includeClaudeUsage: boolean
): Promise<
  | BotTurnEnd
  | (BackgroundWaitScope & { undecidedIn?: string })
  | {
      fallback: NonNullable<Awaited<ReturnType<typeof runFallbackMove>>>
      end: BotTurnEnd
      shared: boolean
    }
  | null
> {
  const withMoveOf = async (end: BotTurnEnd, turnItemId: string, shared = false) => {
    const fallback = await runFallbackMove(host, send.sessionId, turnItemId)
    return fallback ? { fallback, end, shared } : end
  }
  /** A limit, crash or hang that moves the chat to a fallback agent hands the run's work on with it.
   *  Any other end, as a person's Stop, has no such move. */
  const withFallbackMove = async (
    end: BotTurnEnd | BackgroundWaitScope,
    turnItemId = 'outcome' in end ? end.turnItemId : undefined,
    shared = false
  ) => {
    if (!('outcome' in end) || end.outcome === 'success' || turnItemId === undefined) {
      return end
    }
    return withMoveOf(end, turnItemId, shared)
  }
  const liveWork = () => host.reads?.readBackgroundWork?.(send.sessionId)
  // Work that ends during the journal read may open a follow-up turn that read missed.
  const liveBefore = waitForBackground ? liveWork() : undefined
  // Omit tool output so long chats do not decode tool payloads while keeping unsettled sends for soleInput.
  const observed = await observeStructuredSend(
    host,
    send,
    { caller: 'automation-watch', withoutToolOutput: true },
    { signal }
  )
  const { items, cursor } = observed.journal
  if (undecidedIn !== undefined && undecidedIn !== cursor.epoch) {
    // The chat was reset before the other message was placed, so nothing can place it now.
    return unavailable('shared')
  }
  const placed = structuredAgentSessionSendTurn(observed.journal, send)
  const turn = 'turn' in placed && placed.turn
  if (!turn && (await sendTakenBack(host, observed.journal, send.clientMessageId))) {
    return unavailable('unattributed')
  }
  let sent: { itemId: string; turn: AgentJournalTurnLifecycle }
  switch (placed.kind) {
    case 'unsent':
      return unsentRunEnd(send, observed.card)
    case 'edited':
      return unavailable('edited')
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
  const shared = placed.kind === 'shared'
  if (sent.turn.state === 'running') {
    return null
  }
  // Cut by its chat's close that it asked for: no verdict, and nothing of the chat left to wait on.
  const verdict = readAgentJournalTurnOutcome(sent.turn)
  const cut = !verdict && chatClosedOnItsOwnTurn(send)
  const outcome = cut ? 'success' : verdict
  // A turn that stops on a question for the user has not finished yet; a failure still ends it.
  if (!cut && outcome === 'success' && (await observed.asking(sent.itemId)) !== null) {
    return null
  }
  if (shared && outcome === 'success') {
    return waitForBackground && !capExpired && !cut && placed.undecided
      ? { waitingSince: undefined, undecidedIn: cursor.epoch }
      : unavailable('shared')
  }
  if (!outcome) {
    return sent.turn.state === 'interrupted'
      ? withFallbackMove(
          { outcome: 'failure', message: '', interrupted: true },
          sent.itemId,
          shared
        )
      : unavailable('unread')
  }
  const readUsageTurn = () => {
    if (!includeClaudeUsage || shared || cut || outcome !== 'success') {
      return undefined
    }
    const { submissions } = observed.journal
    const submission =
      submissions.findLast((entry) => entry.queuedMessageId === send.clientMessageId) ??
      submissions.find((entry) => entry.clientMessageId === send.clientMessageId)
    return claudeUsageTurn(sent.turn, submission, sent.itemId, items)
  }
  if (waitForBackground && !shared && !cut && outcome === 'success') {
    const live = [liveBefore, liveWork()]
    const closedItsChat = chatClosedOnItsOwnTurn(send)
    const resolved: BotTurnEnd | BackgroundWaitScope = resolveRunBackgroundWork(
      observed.journal,
      sent,
      live,
      capExpired,
      closedItsChat,
      readUsageTurn
    )
    // A wake turn its agent died in has no verdict, so the answer above never names it.
    const crashed = closedItsChat ? undefined : crashedWakeTurn(observed.journal, sent)
    return crashed && 'outcome' in resolved && resolved.turnItemId === undefined
      ? withMoveOf(resolved, crashed)
      : withFallbackMove(resolved)
  }
  const message = shared ? '' : runTurnMessage(items, sent.itemId, outcome)
  const claudeChatTurn = readUsageTurn()
  const end: BotTurnEnd = {
    outcome,
    ...(claudeChatTurn ? { claudeChatTurn } : {}),
    ...(outcome === 'failure' ? { turnItemId: sent.itemId, shared } : {}),
    message,
    ...(outcome === 'success'
      ? pagesBeside(
          message,
          runTurnMessage(items, sent.itemId, outcome, rootAssistantProseWithPages)
        )
      : {}),
    ...(outcome === 'failure'
      ? {
          error: structuredAgentSessionTurnFailureLine(items, sent.itemId),
          providerDetail: structuredAgentSessionTurnFailureDetail(items, sent.itemId)
        }
      : {})
  }
  return withFallbackMove(end, sent.itemId, shared)
}

type RunTurnRead = Awaited<ReturnType<typeof readRunTurn>>

const splitFallbackMove = (read: RunTurnRead) =>
  read && 'fallback' in read
    ? { move: read.fallback, end: read.end, movedShared: read.shared }
    : { move: undefined, end: read, movedShared: false }

const endedShared = (end: RunTurnRead): boolean =>
  end !== null && 'shared' in end && end.shared === true

type WatchOptions = {
  waitForBackgroundWork?: boolean
  followsLimit?: LimitContinuationHost
  fallbackWait?: Omit<Parameters<typeof createRunFallbackWait>[0], 'wake'>
  power?: Pick<BackgroundRunPower, 'awakeNow'>
  backgroundWaitLimitMs?: number
}

/** Started before the prompt is sent, so a turn that ends before its session id is known still
 *  counts. The run re-reads its turn at each turn end and journal change in its session: in a busy
 *  Chat other turns end first, and a turn end is announced only once no queued send is owed. */
export function watchBotTurnEnds(host: BotTurnHost, options?: WatchOptions): BotTurnWatch {
  return followCarriedSend(host, () => watchSession(host, options))
}

function watchSession(host: BotTurnHost, options?: WatchOptions): BotTurnWatch {
  const waitForBackground = options?.waitForBackgroundWork === true
  const bgLimitMs = options?.backgroundWaitLimitMs ?? 30 * 60 * 1000
  // Only this session's changes: a turn that ended before next() is read there, not counted.
  let watched: string | undefined
  let changes = 0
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
        changes += Number(event.completion.sessionId === watched)
      } else {
        return
      }
      wake()
    }
  })
  const dispose = (): void => {
    ended = true
    abort.abort(stopped())
    disposeJournal()
    wake()
    unsubscribeCompletions()
  }
  return {
    dispose,
    next: async (send, includeClaudeUsage) => {
      if (ended) {
        throw stopped()
      }
      watched = send.sessionId
      watchChatClosingOnItsOwnTurn(send, abort.signal)
      let lastWorkSignature: string | undefined
      let undecidedIn: string | undefined
      const journalChanged = createKeyedTrailingEdgeCoalescer(() => {
        changes += 1
        wake()
      }, JOURNAL_WAKE)
      const bgWait = createBackgroundWait(host.reads?.subscribeBackgroundWork, send.sessionId, {
        enabled: waitForBackground,
        limitMs: bgLimitMs,
        power: options?.power,
        onClear: (waiting) => !ended && ((changes += 1), waiting && wake()),
        onExpire: () => !ended && ((changes += 1), wake())
      })
      const fallbackWait = createRunFallbackWait({
        ...options?.fallbackWait,
        wake: () => !ended && ((changes += 1), wake())
      })
      disposeJournal = () => (journalChanged.dispose(), bgWait.stop(), fallbackWait.stop())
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
              journalChanged.schedule(send.sessionId)
              return
            }
            if (event.type === 'batch') {
              const signature = batchWorkSignature(event)
              const workChanged = signature !== undefined && signature !== lastWorkSignature
              if (signature !== undefined) {
                lastWorkSignature = signature
              }
              if (batchChangesTurnEvidence(event, workChanged)) {
                journalChanged.schedule(send.sessionId)
              }
            }
          }
        })
        .catch(() => () => {})
      disposeJournal = () => {
        disposeJournal = () => {}
        journalChanged.dispose()
        bgWait.stop()
        stopLimit?.()
        fallbackWait.stop()
        unsubscribe()
      }
      const followed = options?.followsLimit
      const followLimit = () => followed && createLimitFollower(followed, send.sessionId)
      let limit = followLimit()
      let followedLimit: LimitFollowKind | undefined
      let shared = false
      let countsUsage = includeClaudeUsage === true
      let changedAgent = false
      const stopLimit = followed?.usageLimitContinue.onDispositionChange((id) => {
        if (!id || id === send.sessionId) {
          changes += 1
          wake()
        }
      })
      try {
        while (!ended) {
          const before = changes
          // A journal that can't be read can't tell which turn was the run's.
          const read = await readRunTurn(
            host,
            send,
            abort.signal,
            waitForBackground,
            bgWait.expired(),
            undecidedIn,
            countsUsage
          ).catch(() => unavailable('unread'))
          const { move, end, movedShared } = splitFallbackMove(read)
          if (move?.kind === 'moved') {
            // The move's turn is the run's now; a limit there may move it again.
            shared ||= movedShared
            // In place: a chat closing on its own turn is marked on this object.
            send.clientMessageId = move.clientMessageId
            undecidedIn = undefined
            // Its usage now spans two agents' turns, and one turn's count would be short.
            countsUsage = false
            changedAgent ||= !move.sameAgent
            bgWait.restart()
            fallbackWait.restart()
            // It remembers turns before the move, whose continuation would take the run back.
            followedLimit = limit?.followed ?? followedLimit
            limit = followLimit()
            continue
          }
          // The chat tries its fallback agents before another account, so the run does too.
          if (move && fallbackWait.due()) {
            // The recheck or the move wakes it.
          } else if (end && 'waitingSince' in end) {
            bgWait.arm(end)
            undecidedIn = end.undecidedIn
          } else if (end && !ended) {
            const next =
              limit && 'outcome' in end && end.outcome === 'failure'
                ? await waitForPromiseWithSignal(
                    limit.after(end.turnItemId, send.clientMessageId),
                    abort.signal
                  )
                : null
            if (limit && (ended || before !== changes)) {
              continue
            }
            if (next && next !== 'waiting') {
              shared ||= endedShared(end)
              const { clientMessageId, payloadFingerprint: fingerprint } = next
              send = { ...send, clientMessageId, fingerprint }
              // A move that Orca forgot is followed by its message, and only a move's message names an agent.
              changedAgent ||= next.targetSelection !== undefined
              bgWait.restart()
              fallbackWait.restart()
              continue
            }
            if (next !== 'waiting') {
              const own =
                shared && 'outcome' in end
                  ? end.outcome === 'success'
                    ? unavailable('shared')
                    : { ...end, shared, message: '' }
                  : end
              const result = changedAgent ? { ...own, changedAgent: true as const } : own
              const way = limit?.followed ?? followedLimit
              return way
                ? {
                    ...result,
                    followedLimit: way,
                    ...('outcome' in result &&
                      limit?.gaveUp(result.turnItemId ?? limit.lastTurn) && { gaveUpWait: true })
                  }
                : result
            }
          }
          while (!ended && changes === before) {
            await new Promise<void>((resolve) => (wake = resolve))
          }
        }
        throw stopped()
      } finally {
        dispose()
      }
    }
  }
}
