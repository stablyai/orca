import type { OrchestrationDb } from '../../db/orchestration-db'
import { parseDispatchUtcMs } from '../../db/messages/dispatch-read-mail'
import { shortHash } from '../../db/messages/short-hash'
import { hasRelayedWorkerReport } from '../../db/worker-presence/worker-presence-store'
import {
  stopReportId,
  workerTurnStopDispatchId,
  type WorkerTurnStopDispatch,
  type WorkerTurnStopReportDeps
} from './worker-turn-stop-report'
import { deliverWorkerCommandWake, formatWakeCommandList } from './worker-wake-delivery'

export const WORKER_COMMAND_WAIT_MS = 55 * 60_000
export const WORKER_COMMAND_RETRY_MS = 5 * 60_000
const MAX_STORED_WAKE_SCAN = 1_000

export type CommandWaitItem = { command: string; isDaemon?: boolean }
export type DeadlineWorkerTarget = {
  db: OrchestrationDb
  target: WorkerTurnStopDispatch
  from: string
}
export type CommandDeadlineEvaluationInput = DeadlineWorkerTarget & {
  waitKey: string
  commands: readonly string[]
  waitStartedAt: number
  lastWakeAt?: number
  now: number
  isStillValid?: () => boolean
  deps: WorkerTurnStopReportDeps
}
export type CommandDeadlineOutcome =
  | { status: 'wait'; remainingMs: number; lastWakeAt?: number }
  | { status: 'done' }

export const openTurnBackgroundCommandBlocksWorker = (agent?: string) => agent === 'antigravity'

const DEV_SERVER_RE =
  /(?:^|[;&|]\s*|\s)(?:pnpm|npm|yarn|bun)\s+(?:(?:--filter|-C|--dir|--prefix)\s+\S+\s+)*(?:run\s+)?(?:dev(?::[\w-]+)?|start:dev|serve(?::[\w-]+)?|storybook)\b|\b(?:(?:next|nuxt|astro|storybook|remix|svelte-kit)\s+dev|expo\s+start|react-scripts\s+start|webpack-dev-server|webpack\s+serve|nodemon|ts-node-dev|tsx\s+watch|live-server|http-server|hugo\s+server|jekyll\s+serve|rails\s+s(?:erver)?|flask\s+run|manage\.py\s+runserver|uvicorn|php\s+-S|python3?\s+-m\s+(?:http\.server|uvicorn|flask\s+run|gunicorn))\b/i
const VITE_DEV_RE =
  /(?:^|[;&|]\s*|\s)(?:npx\s+|pnpm\s+(?:exec\s+)?|yarn\s+|bunx\s+)?vite(?:\s+(?:dev|preview|--\S+)|\s*$)/i
const ONE_SHOT_RE = /\b(?:build|test|lint|typecheck|check|export)\b/i

export const isDevServerCommand = (command: string): boolean => {
  const trimmed = command.trim()
  return (
    trimmed.length > 0 &&
    (DEV_SERVER_RE.test(trimmed) || (VITE_DEV_RE.test(trimmed) && !ONE_SHOT_RE.test(trimmed)))
  )
}
export const isIntentionalDaemon = (item: CommandWaitItem): boolean =>
  item.isDaemon === true || isDevServerCommand(item.command)

export const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

export function classifyCommandWait(items: readonly CommandWaitItem[]): string[] | null {
  const commands = items.filter((item) => !isIntentionalDaemon(item)).map((item) => item.command)
  return commands.length > 0 ? commands : null
}

export const commandDeadlineWakeId = (dispatchId: string, waitKey: string, index: number): string =>
  `msg_cmdwait_${shortHash([dispatchId, waitKey, index])}`

function parseWakeAt(row: { created_at: string; payload: string | null }): number {
  try {
    const parsed: unknown = row.payload ? JSON.parse(row.payload) : null
    if (
      isPlainRecord(parsed) &&
      typeof parsed.commandDeadlineAt === 'number' &&
      Number.isFinite(parsed.commandDeadlineAt) &&
      parsed.commandDeadlineAt > 0
    ) {
      return Math.round(parsed.commandDeadlineAt)
    }
  } catch {
    /* fall back */
  }
  return parseDispatchUtcMs(row.created_at)
}

function latestStoredWake(
  db: OrchestrationDb,
  dispatchId: string,
  waitKey: string
): { count: number; lastWakeAt?: number } {
  let count = 0
  let lastWakeAt: number | undefined
  for (let index = 1; index <= MAX_STORED_WAKE_SCAN; index++) {
    const row = db.getMessageById(commandDeadlineWakeId(dispatchId, waitKey, index))
    if (!row) {
      break
    }
    count = index
    lastWakeAt = parseWakeAt(row)
  }
  return { count, lastWakeAt }
}

export async function evaluateCommandDeadline(
  input: CommandDeadlineEvaluationInput
): Promise<CommandDeadlineOutcome> {
  const { db, target, waitKey, now, deps } = input
  const dispatchId = workerTurnStopDispatchId(target)
  const unwakeableId = stopReportId(dispatchId, `unwakeable:deadline:${waitKey}`)
  const alreadyReportedUnwakeable =
    target.kind === 'local'
      ? db.getMessageById(unwakeableId) !== undefined
      : hasRelayedWorkerReport(db, dispatchId, unwakeableId)
  if (alreadyReportedUnwakeable) {
    return { status: 'done' }
  }
  const stored = target.kind === 'local' ? latestStoredWake(db, dispatchId, waitKey) : { count: 0 }
  const lastWakeAt = input.lastWakeAt ?? stored.lastWakeAt
  const referenceAt = lastWakeAt ?? input.waitStartedAt
  const remainingMs = WORKER_COMMAND_WAIT_MS - Math.max(0, now - referenceAt)
  if (remainingMs > 0) {
    return {
      status: 'wait',
      remainingMs,
      ...(lastWakeAt !== undefined && { lastWakeAt })
    }
  }
  const commandText = formatWakeCommandList(input.commands, 'your running command')
  const result = await deliverWorkerCommandWake({
    db,
    target,
    from: input.from,
    wakeMessageId: commandDeadlineWakeId(dispatchId, waitKey, stored.count + 1),
    dedupeKey: `deadline:${waitKey}`,
    trigger: 'deadline',
    commands: input.commands,
    subject: 'Command wait reached 55 min',
    body: `Orca: your wait on ${commandText} has run 55 min. Nothing was stopped. Check whether it is still making progress; stop it if it is hung. This is not coordinator mail; don't reply to it.`,
    payload: JSON.stringify({ commandDeadlineAt: now }),
    isStillValid: input.isStillValid,
    deps
  })
  if (result.outcome === 'reported-lead' || result.outcome === 'skipped-closed') {
    return { status: 'done' }
  }
  if (result.outcome === 'failed') {
    return {
      status: 'wait',
      remainingMs: WORKER_COMMAND_RETRY_MS,
      ...(lastWakeAt !== undefined && { lastWakeAt })
    }
  }
  return { status: 'wait', remainingMs: WORKER_COMMAND_WAIT_MS, lastWakeAt: now }
}
