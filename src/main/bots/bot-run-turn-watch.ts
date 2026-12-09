// A bot automation run's turn: started before its prompt is sent, it ends when the run's own turn does.
import { randomUUID } from 'node:crypto'
import type { AgentJournalTurnOutcome } from '../../shared/agent-status/lifecycle/agent-turn-outcome'
import type {
  AgentJournalSubmission,
  AgentJournalTurnLifecycle
} from '../../shared/agent-session/journal/agent-session-journal-types'
import { structuredAgentSessionTurnReply } from '../../shared/agent-session/requests/structured-agent-session-turn-reply'
import { structuredAgentSessionTurnFailureLine } from '../../shared/agent-session/requests/structured-agent-session-turn-failure'
import { structuredAgentSessionSendTurn } from '../../shared/structured-agent-session-send-turn'
import {
  readAgentJournalTurn,
  readAgentJournalTurnOutcome
} from '../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import type { AgentSessionSubscribeEvent } from '../../shared/agent-session/agent-session-wire'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import { createKeyedTrailingEdgeCoalescer } from '../runtime/client/events/keyed-trailing-edge-coalescer'
import { observeStructuredSend } from '../native-chat/agent-session-wire/delivery/structured-agent-session-send-observation'
import { refusalIsTransientStartFailure } from '../../shared/agent-session/requests/structured-agent-session-dispatch-rejection'
import { awakeNow } from '../power/awake-clock'
import { awakeClock, type BackgroundRunPower } from './bot-background-run'
import { hasLiveBackgroundWork, resolveRunBackgroundWork } from './bot-run-background-work'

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
      /** Why the agent refused the prompt before any turn, such as a failed start. */
      refusal?: AgentJournalSubmission['rejection']
      /** True when the send was rejected before opening any turn. */
      refused?: true
      /** Run-owned background work outlasted the awake-time wait cap; settled with latest prose. */
      backgroundTimedOut?: true
    }
  | { unavailable: BotRunUnavailable }

/** Pre-start failure flags for a bot turn end rejected before any turn opened. */
export function botTurnStartFailureFlags(
  ended: Extract<BotTurnEnd, { outcome: AgentJournalTurnOutcome }>
): { notStarted?: true; retryableStartFailure?: true } {
  if (ended.refused !== true && ended.refusal === undefined) {
    return {}
  }
  return {
    notStarted: true,
    ...(refusalIsTransientStartFailure(ended.refusal)
      ? { retryableStartFailure: true as const }
      : {})
  }
}

/** The message a run sent, which names the turn it started, and its body's fingerprint, which a
 *  queued card keeps until it is edited. */
export type BotRunSend = {
  sessionId: string
  clientMessageId: string
  fingerprint: string
}

export type BotTurnWatch = {
  /** The end of the turn this send started; the watch ends with it. */
  next(send: BotRunSend): Promise<BotTurnEnd>
  dispose(): void
}

type BotTurnHost = Pick<
  StructuredAgentSessionHost,
  'subscribeTurnCompletions' | 'subscribe' | 'journalReads' | 'currentWork'
> & {
  reads?: Pick<StructuredAgentSessionHost['reads'], 'readChildWork'>
}

/** Streaming changes the journal many times a second; the run re-reads it once it settles. */
const JOURNAL_WAKE = { flushMs: 300, maxWaitMs: 2_000 }

const unavailable = (reason: BotRunUnavailable): BotTurnEnd => ({ unavailable: reason })

function backgroundBlocking(
  event: Exclude<AgentSessionSubscribeEvent, { type: 'end' }>
): boolean | undefined {
  const bg =
    event.backgroundTasks === undefined && event.type !== 'batch'
      ? event.page?.backgroundTasks
      : event.backgroundTasks
  return bg === undefined ? undefined : hasLiveBackgroundWork(bg?.children)
}

/** How the turn this send started ended. Null while it hasn't. */
async function readRunTurn(
  host: BotTurnHost,
  send: BotRunSend,
  signal: AbortSignal,
  waitForBackground: boolean,
  capExpired: boolean
): Promise<BotTurnEnd | 'waiting-background' | null> {
  // Omit tool output so long chats do not decode tool payloads while keeping unsettled sends for soleInput.
  const observed = await observeStructuredSend(host, send, { withoutToolOutput: true }, { signal })
  const queued = observed.card?.state === 'waiting'
  const { items } = observed.journal
  const placed = structuredAgentSessionSendTurn(observed.journal, send)
  let sent: { itemId: string; turn: AgentJournalTurnLifecycle }
  switch (placed.kind) {
    case 'unsent':
      return queued ? null : unavailable('removed')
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
  const outcome = readAgentJournalTurnOutcome(sent.turn)
  if (sent.turn.state === 'running') {
    return null
  }
  // A turn that stops on a question for the user has not finished yet; a failure still ends it.
  if (outcome === 'success' && (await observed.asking(sent.itemId)) !== null) {
    return null
  }
  if (shared && outcome === 'success') {
    return unavailable('shared')
  }
  if (!outcome) {
    return unavailable('unread')
  }
  if (waitForBackground && !shared && outcome === 'success') {
    return resolveRunBackgroundWork(
      observed.journal,
      sent,
      host.reads?.readChildWork(send.sessionId),
      capExpired
    )
  }
  const reply = shared ? undefined : structuredAgentSessionTurnReply(items, sent.itemId)
  return {
    outcome,
    message: (outcome === 'success' ? reply?.botProse : undefined) || reply?.prose || '',
    ...(outcome === 'failure'
      ? { error: structuredAgentSessionTurnFailureLine(items, sent.itemId) }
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

/** Started before the prompt is sent, so a turn that ends before its session id is known still
 *  counts. The run re-reads its turn at each turn end and journal change in its session: in a busy
 *  Chat other turns end first, and a turn end is announced only once no queued send is owed. */
export function watchBotTurnEnds(
  host: BotTurnHost,
  options?: {
    waitForBackgroundWork?: boolean
    power?: Pick<BackgroundRunPower, 'awakeNow'>
    backgroundWaitLimitMs?: number
  }
): BotTurnWatch {
  const waitForBackground = options?.waitForBackgroundWork === true
  const bgLimitMs = options?.backgroundWaitLimitMs ?? 30 * 60 * 1000
  const turnEnds = new Map<string, number>()
  const abort = new AbortController()
  let ended = false
  let wake = (): void => {}
  let disposeJournal = (): void => {}
  let bgCap: { expired: () => boolean; stop: () => void } | undefined
  const stopped = () => new Error('Orca stopped watching this run before it reported completion.')
  const unsubscribeCompletions = host.subscribeTurnCompletions({
    id: `bot-run:${randomUUID()}`,
    emit: (event) => {
      if (event.type === 'end') {
        ended = true
        abort.abort(stopped())
        bgCap?.stop()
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
    bgCap?.stop()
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
      let changes = 0
      let lastWorkSignature: string | undefined
      let waitingBackground = false
      let lastBgBlocking: boolean | undefined
      const journalChanged = createKeyedTrailingEdgeCoalescer(() => {
        changes += 1
        wake()
      }, JOURNAL_WAKE)
      disposeJournal = () => journalChanged.dispose()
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
              lastBgBlocking = backgroundBlocking(event)
              journalChanged.schedule(send.sessionId)
              return
            }
            if (event.type === 'batch') {
              const signature = batchWorkSignature(event)
              const workChanged = signature !== undefined && signature !== lastWorkSignature
              lastWorkSignature = signature ?? lastWorkSignature
              const bgBlocking = backgroundBlocking(event)
              const bgCleared =
                waitForBackground &&
                waitingBackground &&
                bgBlocking === false &&
                lastBgBlocking !== false
              lastBgBlocking = bgBlocking ?? lastBgBlocking
              if (batchChangesTurnEvidence(event, workChanged || bgCleared)) {
                journalChanged.schedule(send.sessionId)
              }
            }
          }
        })
        .catch(() => () => {})
      disposeJournal = () => {
        disposeJournal = () => {}
        journalChanged.dispose()
        unsubscribe()
      }
      const seen = () => (turnEnds.get(send.sessionId) ?? 0) + changes
      try {
        while (!ended) {
          const before = seen()
          // A journal that can't be read can't tell which turn was the run's.
          const end = await readRunTurn(
            host,
            send,
            abort.signal,
            waitForBackground,
            bgCap?.expired() ?? false
          ).catch(() => unavailable('unread'))
          waitingBackground = end === 'waiting-background'
          if (end === 'waiting-background') {
            if (!bgCap) {
              const clock = awakeClock(options?.power ?? { awakeNow })
              const done = Promise.withResolvers<void>()
              bgCap = { expired: () => clock.awakeFor() >= bgLimitMs, stop: () => done.resolve() }
              void clock
                .limit(done.promise, bgLimitMs)
                .then((res) => res === 'timed_out' && !ended && ((changes += 1), wake()))
            }
          } else if (end && !ended) {
            return end
          }
          while (!ended && seen() === before) {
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
