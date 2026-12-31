import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { getProfileUserDataPath } from '../../../../orca-profiles/profile-storage-paths'
import type { OrchestrationDb } from '../../db/orchestration-db'
import type { DispatchContextRow } from '../../db/orchestration-records'
import { reconcileLocalWorkerDoneMessage } from '../lifecycle/lifecycle-reconciliation'
import type { AgentSessionStatusSummary } from '../../../../../shared/agent-session/agent-session-wire'
import type { AgentSessionTurnCompletionEvent } from '../../../../../shared/agent-session/view/agent-session-turn-completion-wire'
import { AGENT_DONE_QUIET_MS } from '../../../../../shared/agent-status/lifecycle/agent-transitions'
import { chatWorkerDispatches } from './chat-worker-error-escalation'
import { readCoordinatorMailSnapshot } from '../../db/messages/dispatch-read-mail'
import {
  readMaxMessageSequence,
  readWorkingTurnAfterSequence,
  readWorkingTurnStartedAt
} from '../../db/worker-presence/worker-presence-store'
import { dispatchReportMailbox } from '../reports/dispatch-report-mailbox'
import type { ApprovalCoordinator } from '../../../../native-chat/agent-session-wire/observations/structured-agent-session-coordinator-approval-hold'
import type { WorkerTurnStopReportDeps } from './worker-turn-stop-report'
import { observeWorker, type WorkerRest } from './worker-presence-report'
import {
  readChatWorkerPrompt,
  type ChatWorkerPromptReader
} from '../approvals/chat-worker-approval-prompt'
import {
  ChatWorkerApprovalWatch,
  type ChatJournalWatch
} from '../approvals/chat-worker-approval-watch'
import { workerApprovalPayload } from '../approvals/worker-approval'
import type { AgentJournalApprovalItem } from '../../../../../shared/agent-session/journal/agent-session-journal-types'

type WorkerStatus = Pick<AgentSessionStatusSummary, 'status' | 'lastAssistantMessage'> &
  Partial<Pick<AgentSessionStatusSummary, 'agent'>>

// Defer saved-report observation until the installed host is available.
const ADOPT_AFTER_MS = 5_000

type ChatStop = {
  sessionId: string
  /** The turn or prompt: one rest, however often it is seen. */
  stopKey: string
  reason: WorkerRest['reason']
  awaitsReply?: boolean
  /** A prompt event's journal item id. */
  promptId?: string
}

/** Failures already escalate as chat errors; a stopped or replaced turn is the user's own doing. */
function chatStop(event: AgentSessionTurnCompletionEvent): ChatStop | null {
  if (event.type === 'prompt') {
    const { sessionId, promptId } = event.prompt
    return { sessionId, stopKey: `prompt:${promptId}`, reason: 'needs-input', promptId }
  }
  if (event.type !== 'completion' || event.completion.outcome !== 'success') {
    return null
  }
  const { sessionId, turnId, awaitingUser } = event.completion
  return {
    sessionId,
    stopKey: `turn:${turnId}`,
    reason: awaitingUser ? 'needs-input' : 'finished',
    ...(awaitingUser ? { awaitsReply: true } : {})
  }
}

/** Reports a chat worker whose turn ended (or stopped at a prompt) while its Dispatch is open.
 *  A finished turn waits out the quiet period, as a terminal's does, and while its Dispatch is still
 *  starting: the turn that reported ends just before the follow-up it claimed hands over its task. */
export function chatWorkerTurnStopReporter(
  deps: WorkerTurnStopReportDeps & { openExistingDb?: () => unknown },
  setTimer: (run: () => void, delayMs: number) => void | (() => void) = (run, delayMs) => {
    const timer = setTimeout(run, delayMs)
    timer.unref?.()
    return () => clearTimeout(timer)
  },
  readPrompt: ChatWorkerPromptReader = readChatWorkerPrompt,
  watchJournal?: ChatJournalWatch,
  now: () => number = Date.now
) {
  const latestEdges = new Map<string, { isPrompt: boolean }>()
  // A turn begins after its session's previous turn completed; a prompt arrives mid-turn and bounds nothing.
  const previousCompletionAt = new Map<string, number>()
  const previousCompletionSequence = new Map<string, number>()
  const inFlightAfterSequence = new Map<string, number>()
  const lifetime = new AbortController()
  const timers = new Set<() => void>()
  const schedule = (run: () => void, delayMs: number): void => {
    if (lifetime.signal.aborted) {
      return
    }
    let cancel: void | (() => void)
    const stop = () => {
      cancel?.()
      timers.delete(stop)
    }
    timers.add(stop)
    cancel = setTimer(() => {
      timers.delete(stop)
      if (!lifetime.signal.aborted) {
        run()
      }
    }, delayMs)
  }
  const approvals = new ChatWorkerApprovalWatch({
    ...deps,
    readPrompt,
    watchJournal,
    signal: lifetime.signal
  })
  const onTurnAttention = (
    event: AgentSessionTurnCompletionEvent,
    readStatus: (sessionId: string) => WorkerStatus | undefined
  ): void | Promise<ApprovalCoordinator | null> => {
    try {
      if (lifetime.signal.aborted) {
        return
      }
      const sessionId =
        event.type === 'completion'
          ? event.completion.sessionId
          : event.type === 'prompt'
            ? event.prompt.sessionId
            : undefined
      if (!sessionId) {
        return
      }
      // Any later edge, even one not reported (a failed or cancelled turn), supersedes a pending stop;
      // only prompts in a row wait side by side, so they share one edge.
      const isPrompt = event.type === 'prompt'
      const latest = latestEdges.get(sessionId)
      const edge = isPrompt && latest?.isPrompt ? latest : { isPrompt }
      latestEdges.set(sessionId, edge)
      const previousTurnEndedAt = previousCompletionAt.get(sessionId)
      const prevSeq = previousCompletionSequence.get(sessionId)
      const db = deps.getDb()
      const stop = chatStop(event)
      // The Dispatch a stop belongs to is one open when it was seen.
      // Mail taken after the turn ended belongs to the next turn, though it lands before this report.
      const seen =
        stop && db
          ? new Map(
              chatWorkerDispatches(stop.sessionId, db).map(({ dispatch }) => {
                const key = `${stop.sessionId}:${dispatch.id}`
                const workingSeq =
                  inFlightAfterSequence.get(key) ?? readWorkingTurnAfterSequence(db, dispatch.id)
                const turnStartedAfterSequence =
                  prevSeq !== undefined && workingSeq !== undefined
                    ? Math.max(prevSeq, workingSeq)
                    : (prevSeq ?? workingSeq)
                if (event.type === 'prompt' && turnStartedAfterSequence !== undefined) {
                  inFlightAfterSequence.set(key, turnStartedAfterSequence)
                }
                const turnStartedAt =
                  previousTurnEndedAt ?? readWorkingTurnStartedAt(db, dispatch.id)
                return [
                  dispatch.id,
                  {
                    ...readCoordinatorMailSnapshot(db, dispatch.id),
                    ...(turnStartedAt !== undefined ? { turnStartedAt } : {}),
                    ...(turnStartedAfterSequence !== undefined ? { turnStartedAfterSequence } : {})
                  }
                ]
              })
            )
          : null
      if (event.type === 'completion') {
        previousCompletionAt.set(sessionId, now())
        if (db) {
          previousCompletionSequence.set(sessionId, readMaxMessageSequence(db))
        }
        for (const key of inFlightAfterSequence.keys()) {
          if (key.startsWith(`${sessionId}:`)) {
            inFlightAfterSequence.delete(key)
          }
        }
      }
      if (!stop || !db || !seen?.size) {
        return
      }
      let approval: AgentJournalApprovalItem | null = null
      let coordinator: ApprovalCoordinator | null = null
      const deliver = (): void => {
        try {
          if (lifetime.signal.aborted) {
            return
          }
          const current = deps.getDb()
          const status = readStatus(stop.sessionId)
          // A newer edge supersedes this one, and a queued follow-up already started the next turn.
          if (
            latestEdges.get(stop.sessionId) !== edge ||
            !current ||
            status?.status === 'working' ||
            // A turn its own background tasks hold open is a wait, which those waits record.
            (stop.reason === 'finished' && deps.chatWaitsOnBackground?.(stop.sessionId) === true)
          ) {
            return
          }
          const open = chatWorkerDispatches(stop.sessionId, current).filter(({ dispatch }) =>
            seen.has(dispatch.id)
          )
          if (
            stop.reason === 'finished' &&
            open.some(
              (d) => current.workerDispatches.getWorkerDispatch(d.dispatch.id)?.state === 'starting'
            )
          ) {
            schedule(deliver, AGENT_DONE_QUIET_MS)
            return
          }
          if (
            status?.agent === 'gemini-app' &&
            stop.reason === 'finished' &&
            event.type === 'completion' &&
            open.length === 1
          ) {
            void reportGeminiAppResult(
              current,
              stop.sessionId,
              open[0].dispatch,
              event.completion.turnId,
              () =>
                !lifetime.signal.aborted &&
                generations.get(stop.sessionId) === generation &&
                current === deps.getDb() &&
                readStatus(stop.sessionId)?.status !== 'working',
              deps.notify
            ).catch(() => console.warn('[orchestration] Unconfirmed Gemini App result'))
            return
          }
          for (const { dispatch, from } of open) {
            if (lifetime.signal.aborted) {
              return
            }
            const candidate =
              approval && stop.promptId && status?.agent !== 'gemini-app'
                ? workerApprovalPayload({
                    approvalId: stop.promptId,
                    item: approval,
                    worker: { handle: from, dispatchId: dispatch.id, taskId: dispatch.task_id }
                  })
                : undefined
            // A prompt Orca can't answer either way is a plain prompt: only the worker's chat can.
            const payload = candidate?.allowedActions.length ? candidate : undefined
            const reported = observeWorker(
              current,
              { kind: 'local', dispatch },
              {
                presence: 'at-rest',
                fence: stop.stopKey,
                legacyStopKey: stop.stopKey,
                endInferred: stop.reason === 'finished' && deps.chatTurnEndInferred?.(sessionId),
                rest: {
                  from,
                  reason: stop.reason,
                  // Unknown when no prior turn or working edge bounded this turn: a duplicate alert beats hiding a stall.
                  ...seen.get(dispatch.id),
                  // The payload names the prompt; the agent's prose before it adds nothing.
                  lastOutput: payload ? undefined : status?.lastAssistantMessage,
                  ...(stop.awaitsReply ? { awaitsReply: true } : {}),
                  ...(payload ? { approval: payload } : {})
                }
              },
              // A mail wait answers no approval, and a held one would be lost to the next prompt.
              payload ? { ...deps, isWaitingForMail: () => false } : deps
            )
            if (payload) {
              approvals.track(stop.sessionId, payload.approvalId, dispatch.id)
              // Answered between the read and this report: no later journal change would say so.
              void approvals.check(stop.sessionId, payload.approvalId)
              if (
                reported &&
                !payload.personOnly &&
                payload.allowedActions.includes('allow') &&
                payload.allowedActions.includes('deny') &&
                deps.coordinatorApprovals?.() === true
              ) {
                const live = deps.liveCoordinator?.(dispatchReportMailbox(current, dispatch))
                // A chat stopped at its own approval cannot answer it.
                if (live && live.sessionId !== stop.sessionId) {
                  coordinator = live
                }
              }
            }
          }
        } catch (error) {
          console.warn('[orchestration] chat worker stop report failed', error)
        }
      }
      if (stop.reason === 'finished') {
        schedule(deliver, AGENT_DONE_QUIET_MS)
      } else if (stop.promptId) {
        // A permission prompt is reported with what it asks; anything else as a plain prompt.
        const promptId = stop.promptId
        return readPrompt(stop.sessionId, promptId)
          .catch(() => null)
          .then((prompt) => {
            // Answered meanwhile: the chat may still wait, but on another prompt with its own report.
            if (prompt && prompt.body.resolution.state !== 'pending') {
              return null
            }
            approval = prompt?.body ?? null
            deliver()
            return coordinator
          })
      } else {
        deliver()
      }
    } catch (error) {
      console.warn('[orchestration] chat worker stop report failed', error)
    }
  }
  return {
    onTurnAttention,
    start: () =>
      schedule(() => {
        void Promise.resolve()
          .then(() => {
            if (lifetime.signal.aborted) {
              return
            }
            deps.openExistingDb?.()
            return approvals.adopt()
          })
          .catch((error: unknown) => {
            console.warn('[orchestration] chat worker approval adoption failed', error)
          })
      }, ADOPT_AFTER_MS),
    stop: () => {
      lifetime.abort()
      for (const cancel of timers) {
        cancel()
      }
      latestEdges.clear()
      previousCompletionAt.clear()
      previousCompletionSequence.clear()
      inFlightAfterSequence.clear()
    }
  }
}

/** A chat worker's turn started: its rest, if any, is over. Called once per working edge, which follows
 *  an edge that was not working, so each is a turn of its own even when no rest was recorded. */
export function observeChatWorkerWorking(sessionId: string, deps: WorkerTurnStopReportDeps): void {
  try {
    const db = deps.getDb()
    // A chat its background tasks hold working has not started a turn.
    if (!db || deps.chatWaitsOnBackground?.(sessionId) === true) {
      return
    }
    for (const { dispatch } of chatWorkerDispatches(sessionId, db)) {
      // Working again, it owes no usage-limit stall.
      deps.usageLimitStall?.release(dispatch.id)
      observeWorker(db, { kind: 'local', dispatch }, { presence: 'working', newTurn: true }, deps)
    }
  } catch (error) {
    console.warn('[orchestration] chat worker presence failed', error)
  }
}

function digest(...parts: string[]): string {
  return createHash('sha256').update(parts.join('\0')).digest('hex')
}

// A preview, an idle window or a different Attempt's answer cannot settle a worker.
async function reportGeminiAppResult(
  db: OrchestrationDb,
  session: string,
  dispatch: DispatchContextRow,
  turn: string,
  current: () => boolean,
  notify: WorkerTurnStopReportDeps['notify']
): Promise<void> {
  const key = digest('worker', dispatch.run_id, dispatch.task_id)
  const path = join(getProfileUserDataPath(), 'gemini-app', `${key}.json`)
  const record: unknown = JSON.parse(await readFile(path, 'utf8'))
  if (
    !record ||
    typeof record !== 'object' ||
    !('attempt' in record && record.attempt === digest(dispatch.id)) ||
    !('session' in record && record.session === digest(session)) ||
    !('turn' in record && record.turn === digest(turn)) ||
    !('phase' in record && record.phase === 'complete') ||
    !('reply' in record && typeof record.reply === 'string' && record.reply.trim()) ||
    record.reply.length > 64000 ||
    !current()
  ) {
    return
  }
  const body = record.reply
  const id = `gemini-app:${dispatch.id}`
  const mailbox = db.messages.commitMessageMutation(() => {
    const active = chatWorkerDispatches(session, db)
    if (
      active.length !== 1 ||
      active[0].dispatch.id !== dispatch.id ||
      db.inbox.getMessageById(id)
    ) {
      return null
    }
    const to = dispatchReportMailbox(db, dispatch)
    const message = db.messages.insertMessage({
      id,
      from: active[0].from,
      senderPaneKey: active[0].paneKey,
      to,
      subject: 'Gemini App Tasks',
      body,
      type: 'worker_done',
      runId: dispatch.run_id,
      senderDispatchId: dispatch.id,
      payload: JSON.stringify({
        dispatchId: dispatch.id,
        taskId: dispatch.task_id,
        outcome: 'succeeded'
      })
    })
    if (reconcileLocalWorkerDoneMessage(db, message).action !== 'completed') {
      throw new Error('Gemini App worker is no longer current.')
    }
    return to
  })
  if (mailbox) {
    notify(mailbox, 'worker_done', id)
  }
}
