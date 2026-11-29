import type { BotWorkCloseReason, BotWorkHost, BotWorkRef, BotWorkRow } from './bot-work-store'
import { ownPullRequest } from './bot-work-pr-match'
import type { BotWorkCheck, BotWorkRecordDeps, BotWorkWorker } from './bot-work-types'

export type BotWorkReadMode = 'all' | 'active'

export type BotWorkCloseEntry = { ref: BotWorkRef; reason: BotWorkCloseReason }

export type BotWorkHostReadDeps = Pick<BotWorkRecordDeps, 'workers'> & {
  closeBatch: (entries: readonly BotWorkCloseEntry[]) => Promise<void>
}

type WorkerRead =
  | { row: BotWorkRow; worker: BotWorkWorker | null }
  | { row: BotWorkRow; closeReason: BotWorkCloseReason }

type CandidateOutcome =
  | { kind: 'live'; check: BotWorkCheck }
  | { kind: 'close'; entry: BotWorkCloseEntry }
  | { kind: 'skip' }

const WORKSPACE_READ_CONCURRENCY = 8

/** The proof a row's work is over from its worker as read, or the worker to read on with. */
function judge(
  row: BotWorkRow,
  workers: ReadonlyMap<string, BotWorkWorker | null> | null
): WorkerRead {
  // Left out of the read: it couldn't be read, which proves nothing.
  if (!workers?.has(row.dispatchId)) {
    return { row, worker: null }
  }
  const worker = workers.get(row.dispatchId) ?? null
  if (!worker || worker.host !== row.host) {
    return { row, closeReason: 'task_gone' }
  }
  if (worker.stopped) {
    return { row, closeReason: 'stopped' }
  }
  return worker.startFailed ? { row, closeReason: 'start_failed' } : { row, worker }
}

/** Groups rows by host in first-seen host order, preserving each host's row order. */
export function groupBotWorkRowsByHost(
  rows: readonly BotWorkRow[]
): Map<BotWorkHost, BotWorkRow[]> {
  const byHost = new Map<BotWorkHost, BotWorkRow[]>()
  for (const row of rows) {
    const group = byHost.get(row.host)
    if (group) {
      group.push(row)
    } else {
      byHost.set(row.host, [row])
    }
  }
  return byHost
}

async function mapConcurrent<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<R>
): Promise<R[]> {
  const results: R[] = []
  let next = 0
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next
      next += 1
      results[index] = await fn(items[index])
    }
  })
  await Promise.all(workers)
  return results
}

async function* streamConcurrent<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<R>
): AsyncGenerator<R> {
  type Tracked = Promise<readonly [Tracked, R]>
  const pending = new Set<Tracked>()
  let next = 0
  const enqueue = (): void => {
    while (pending.size < limit && next < items.length) {
      const item = items[next]!
      next += 1
      const tracked: Tracked = fn(item).then((value) => [tracked, value] as const)
      pending.add(tracked)
    }
  }
  enqueue()
  while (pending.size > 0) {
    const [done, value] = await Promise.race(pending)
    pending.delete(done)
    enqueue()
    yield value
  }
}

async function resolveCandidate(
  candidate: { row: BotWorkRow; worker: BotWorkWorker | null },
  workspace: ReturnType<BotWorkRecordDeps['workspaces']>,
  mode: BotWorkReadMode
): Promise<CandidateOutcome> {
  const { row, worker } = candidate
  if (!worker) {
    return { kind: 'live', check: { row, worker: null, workspace: null } }
  }
  if (mode === 'active') {
    if (worker.host !== 'local') {
      // Remote workspaces never prove 'gone' and never carry a PR; active work ignores workspace name.
      return worker.state === 'working' || worker.state === 'unverifiable'
        ? { kind: 'live', check: { row, worker, workspace: null } }
        : { kind: 'skip' }
    }
    if (worker.state === 'failed') {
      return { kind: 'skip' }
    }
    if (worker.state === 'completed') {
      if (!worker.worktreeId) {
        return { kind: 'skip' }
      }
      const found = await workspace(worker, { openPrOnly: true }).catch(() => null)
      if (found === 'gone') {
        return { kind: 'close', entry: { ref: row, reason: 'workspace_gone' } }
      }
      const pr = found ? ownPullRequest(found) : null
      return pr && (pr.state === 'open' || pr.state === 'draft')
        ? { kind: 'live', check: { row, worker, workspace: found } }
        : { kind: 'skip' }
    }
  }
  const found = await workspace(worker).catch(() => null)
  return found === 'gone'
    ? { kind: 'close', entry: { ref: row, reason: 'workspace_gone' } }
    : { kind: 'live', check: { row, worker, workspace: found } }
}

async function prepareHostCandidates(
  deps: BotWorkHostReadDeps,
  hostRows: readonly BotWorkRow[]
): Promise<{ row: BotWorkRow; worker: BotWorkWorker | null }[]> {
  if (hostRows.length === 0) {
    return []
  }
  const workers = await deps.workers(hostRows.map((entry) => entry.dispatchId)).catch(() => null)
  const workerCloses: BotWorkCloseEntry[] = []
  const candidates: { row: BotWorkRow; worker: BotWorkWorker | null }[] = []
  for (const row of hostRows) {
    const judged = judge(row, workers)
    if ('closeReason' in judged) {
      workerCloses.push({ ref: row, reason: judged.closeReason })
    } else {
      candidates.push(judged)
    }
  }
  if (workerCloses.length > 0) {
    await deps.closeBatch(workerCloses)
  }
  return candidates
}

/** Validates one host's rows and yields each live or close outcome as its workspace finishes,
 *  so a slow workspace on the same host never hides an already-ready PR past a caller timeout. */
export async function* streamBotWorkHostRows(
  deps: BotWorkHostReadDeps,
  hostRows: readonly BotWorkRow[],
  workspace: ReturnType<BotWorkRecordDeps['workspaces']>,
  mode: BotWorkReadMode = 'all'
): AsyncGenerator<BotWorkCheck> {
  const candidates = await prepareHostCandidates(deps, hostRows)
  if (candidates.length === 0) {
    return
  }
  for await (const outcome of streamConcurrent(
    candidates,
    WORKSPACE_READ_CONCURRENCY,
    (candidate) => resolveCandidate(candidate, workspace, mode)
  )) {
    if (outcome.kind === 'close') {
      await deps.closeBatch([outcome.entry])
    } else if (outcome.kind === 'live') {
      yield outcome.check
    }
  }
}

/** Validates one host's rows with one worker read and batched closes. Worker-level proofs close
 *  before any workspace wait, while the read is fresh (a follow-up revives a stopped worker). */
export async function readBotWorkHostRows(
  deps: BotWorkHostReadDeps,
  hostRows: readonly BotWorkRow[],
  workspace: ReturnType<BotWorkRecordDeps['workspaces']>,
  mode: BotWorkReadMode = 'all'
): Promise<BotWorkCheck[]> {
  const candidates = await prepareHostCandidates(deps, hostRows)
  if (candidates.length === 0) {
    return []
  }
  const outcomes = await mapConcurrent(candidates, WORKSPACE_READ_CONCURRENCY, (candidate) =>
    resolveCandidate(candidate, workspace, mode)
  )
  const workspaceCloses: BotWorkCloseEntry[] = []
  const live: BotWorkCheck[] = []
  for (const outcome of outcomes) {
    if (outcome.kind === 'close') {
      workspaceCloses.push(outcome.entry)
    } else if (outcome.kind === 'live') {
      live.push(outcome.check)
    }
  }
  if (workspaceCloses.length > 0) {
    await deps.closeBatch(workspaceCloses)
  }
  return live
}
