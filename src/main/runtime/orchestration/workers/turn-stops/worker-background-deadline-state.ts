import { z } from 'zod'
import { lazyZodSchema } from '../../../../../shared/schema/lazy-zod-schema'
import type { AgentStatusIpcPayload } from '../../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { readWorkerPresence } from '../../db/worker-presence/worker-presence-store'
import { restoredWords } from './stored-rest-words'
import { classifyWorkerWait } from './worker-command-deadline-policy'
import { observeWorker } from './worker-presence-report'
import { terminalRequestError } from './terminal-request-error'
import {
  failedLeadTurnFence,
  type WorkerTurnStopDispatch,
  type WorkerTurnStopReportDeps
} from './worker-turn-stop-report'

const RUNNING_REMOTE_STATES: ReadonlySet<string> = new Set(['ready', 'start_unknown'])

const StoredWordsSchema = lazyZodSchema(() =>
  z.object({
    lastOutput: z.unknown().optional(),
    quietWaitWords: z.unknown().optional()
  })
)

export type BackgroundDeadlineWorker = {
  db: OrchestrationDb
  target: WorkerTurnStopDispatch
  from: string
}

export function classifyEndedBackgroundWait(
  originSince: number,
  commands: readonly string[],
  timeoutMs: number | undefined,
  agent?: string
) {
  return classifyWorkerWait({
    agent,
    turn: 'ended',
    turnKey: `background:${originSince}`,
    waitStartedAt: originSince,
    waitAnchor: `bg:${originSince}`,
    foregroundCommands: [],
    backgroundCommands:
      commands.length > 0
        ? commands.map((label, index) => ({
            id: `bg:${originSince}:${index}`,
            label,
            ...(timeoutMs !== undefined ? { timeoutMs } : {}),
            startedAt: originSince
          }))
        : [
            {
              id: `bg:${originSince}`,
              ...(timeoutMs !== undefined ? { timeoutMs } : {}),
              startedAt: originSince
            }
          ]
  })
}

export function backgroundWorkerReadyState(
  worker: BackgroundDeadlineWorker,
  dispatchId: string
): 'ready' | 'held' | 'skip' {
  if (worker.target.kind === 'local') {
    const state = worker.db.getWorkerDispatch(dispatchId)?.state
    return state === 'starting'
      ? 'held'
      : worker.db.isWorkerStopRequested(dispatchId)
        ? 'skip'
        : 'ready'
  }
  const attachment = worker.db.getRemoteDispatchAttachment(dispatchId)
  return attachment?.state === 'starting'
    ? 'held'
    : attachment && RUNNING_REMOTE_STATES.has(attachment.state)
      ? 'ready'
      : 'skip'
}

export function isBackgroundWorkerHeld(
  worker: BackgroundDeadlineWorker,
  dispatchId: string,
  deps: Pick<WorkerTurnStopReportDeps, 'isWaitingForMail'>
): boolean {
  return (
    deps.isWaitingForMail(`dispatch:${dispatchId}`) ||
    worker.db.awaitsAnswerToLatestQuestion(dispatchId) ||
    (worker.target.kind === 'local' && worker.db.hasOpenHelperDispatch(dispatchId))
  )
}

export function sharesBackgroundCommand(
  previous: readonly string[],
  next: readonly string[]
): boolean {
  if (previous.length === 0 || next.length === 0) {
    return true
  }
  const prevSet = new Set(previous)
  return next.some((cmd) => prevSet.has(cmd))
}

export function readStoredBackgroundWords(
  db: OrchestrationDb,
  dispatchId: string
): string | undefined {
  const report = readWorkerPresence(db, dispatchId)?.report
  if (!report) {
    return undefined
  }
  try {
    const parsed = StoredWordsSchema.safeParse(JSON.parse(report))
    return parsed.success
      ? restoredWords(parsed.data.lastOutput, parsed.data.quietWaitWords)
      : undefined
  } catch {
    return undefined
  }
}

export function observeBackgroundWaitRest(
  worker: BackgroundDeadlineWorker,
  paneKey: string,
  wait: { since: number; commands: string[] },
  originSince: number,
  row: AgentStatusIpcPayload | null,
  deps: WorkerTurnStopReportDeps
): void {
  observeWorker(
    worker.db,
    worker.target,
    {
      presence: 'at-rest',
      fence: `background:${wait.since}`,
      legacyStopKey: `${paneKey}:background:${wait.since}`,
      rest: {
        from: worker.from,
        reason: 'background-wait',
        backgroundWait: {
          ...wait,
          paneKey,
          ...(originSince !== wait.since ? { originSince } : {}),
          ...(row?.structuredHost ? { chat: true } : {})
        },
        lastOutput: row?.lastAssistantMessage,
        turnStartedAt: row?.turnStartedAt
      }
    },
    deps
  )
}

export function observeFailedLeadTurnRest(
  workers: readonly BackgroundDeadlineWorker[],
  paneKey: string,
  since: number,
  row: AgentStatusIpcPayload,
  deps: WorkerTurnStopReportDeps
): void {
  const fence = failedLeadTurnFence(since)
  const requestError = terminalRequestError(row)
  for (const worker of workers) {
    observeWorker(
      worker.db,
      worker.target,
      {
        presence: 'at-rest',
        fence,
        legacyStopKey: `${paneKey}:${fence}`,
        rest: {
          from: worker.from,
          reason: 'errored',
          turnStartedAt: row.turnStartedAt,
          lastOutput: requestError ? undefined : row.lastAssistantMessage,
          ...(requestError ? { requestError } : {})
        }
      },
      deps
    )
  }
}
