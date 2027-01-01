import { isFolderWorkspaceInstanceId, splitWorktreeId } from '#shared/worktree/id'
import type { BotWorkCloseReason, BotWorkHost, BotWorkRef, BotWorkRow } from './bot-work-store'
import { ownPullRequest } from './bot-work-pr-match'
import type { BotWorkCheck, BotWorkRecordDeps, BotWorkWorker } from './bot-work-types'

export type BotWorkReadMode = 'all' | 'active'

export type BotWorkCloseEntry = { ref: BotWorkRef; reason: BotWorkCloseReason }

type BotWorkHostReadDeps = Pick<BotWorkRecordDeps, 'workers'> & {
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

/** Settled non-PR work (remote, folder, or worktreeless) needs no superseded row. */
function isSettledWithoutPr(worker: BotWorkWorker): boolean {
  if (worker.state !== 'completed' && worker.state !== 'failed') {
    return false
  }
  if (worker.host !== 'local' || !worker.worktreeId) {
    return true
  }
  const parsed = splitWorktreeId(worker.worktreeId)
  return (
    !parsed ||
    !parsed.repoId ||
    !parsed.worktreePath ||
    isFolderWorkspaceInstanceId(worker.worktreeId)
  )
}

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
  if (worker.startFailed) {
    return { row, closeReason: 'start_failed' }
  }
  return !row.current && isSettledWithoutPr(worker)
    ? { row, closeReason: 'superseded' }
    : { row, worker }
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

type Settled<R> = { ok: true; value: R } | { ok: false; error: unknown }

async function* streamConcurrentBatches<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<R>
): AsyncGenerator<R[]> {
  const pending = new Set<Promise<void>>()
  const settled: Settled<R>[] = []
  let next = 0
  const enqueue = (): void => {
    while (pending.size < limit && next < items.length) {
      const item = items[next]!
      next += 1
      const tracked = fn(item).then(
        (value) => {
          pending.delete(tracked)
          settled.push({ ok: true, value })
        },
        (error: unknown) => {
          pending.delete(tracked)
          settled.push({ ok: false, error })
        }
      )
      pending.add(tracked)
    }
  }
  enqueue()
  while (pending.size > 0 || settled.length > 0) {
    if (settled.length === 0) {
      await Promise.race(pending)
    }
    const entries = settled.splice(0)
    enqueue()
    const values: R[] = []
    for (const entry of entries) {
      if (!entry.ok) {
        throw entry.error
      }
      values.push(entry.value)
    }
    if (values.length > 0) {
      yield values
    }
  }
}

async function* mergeAsyncBatches<T>(
  generators: readonly AsyncGenerator<T[]>[]
): AsyncGenerator<T[]> {
  if (generators.length === 0) {
    return
  }
  if (generators.length === 1) {
    yield* generators[0]!
    return
  }
  const pending = new Set<Promise<void>>()
  const ready: T[] = []
  const errors: unknown[] = []
  const pull = (gen: AsyncGenerator<T[]>): void => {
    const step = gen.next().then(
      (res) => {
        pending.delete(step)
        if (!res.done) {
          ready.push(...res.value)
          pull(gen)
        }
      },
      (error: unknown) => {
        pending.delete(step)
        errors.push(error)
      }
    )
    pending.add(step)
  }
  try {
    for (const gen of generators) {
      pull(gen)
    }
    while (pending.size > 0 || ready.length > 0 || errors.length > 0) {
      if (ready.length === 0 && errors.length === 0) {
        await Promise.race(pending)
      }
      if (ready.length > 0) {
        yield ready.splice(0)
      }
      if (errors.length > 0) {
        throw errors.shift()
      }
    }
  } finally {
    for (const gen of generators) {
      void gen.return(undefined).catch(() => {})
    }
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
      const found = await workspace(worker, { openPrOnly: true, prOnly: true }).catch(() => null)
      if (found === 'gone') {
        return { kind: 'close', entry: { ref: row, reason: 'workspace_gone' } }
      }
      const pr = found ? ownPullRequest(found) : null
      return pr && (pr.state === 'open' || pr.state === 'draft')
        ? { kind: 'live', check: { row, worker, workspace: found } }
        : { kind: 'skip' }
    }
  }
  const read =
    mode === 'active' ? workspace(worker, { openPrOnly: true, prOnly: true }) : workspace(worker)
  const found = await read.catch(() => null)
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

async function applyOutcomes(
  deps: Pick<BotWorkHostReadDeps, 'closeBatch'>,
  outcomes: readonly CandidateOutcome[]
): Promise<BotWorkCheck[]> {
  const closes: BotWorkCloseEntry[] = []
  const live: BotWorkCheck[] = []
  for (const outcome of outcomes) {
    if (outcome.kind === 'close') {
      closes.push(outcome.entry)
    } else if (outcome.kind === 'live') {
      live.push(outcome.check)
    }
  }
  if (closes.length > 0) {
    await deps.closeBatch(closes)
  }
  return live
}

/** Validates one host's rows and yields each settled batch of live checks as workspaces finish,
 *  batching closes per settled wave so a slow workspace never blocks ready PR links. */
async function* streamBotWorkHostRowBatches(
  deps: BotWorkHostReadDeps,
  hostRows: readonly BotWorkRow[],
  workspace: ReturnType<BotWorkRecordDeps['workspaces']>,
  mode: BotWorkReadMode = 'all'
): AsyncGenerator<BotWorkCheck[]> {
  const candidates = await prepareHostCandidates(deps, hostRows)
  if (candidates.length === 0) {
    return
  }
  for await (const outcomes of streamConcurrentBatches(
    candidates,
    WORKSPACE_READ_CONCURRENCY,
    (candidate) => resolveCandidate(candidate, workspace, mode)
  )) {
    const live = await applyOutcomes(deps, outcomes)
    if (live.length > 0) {
      yield live
    }
  }
}

/** Streams validated live-row batches across all hosts concurrently so neither a slow workspace
 *  nor a slow host delays ready PR links on another workspace or host. */
export function streamBotWorkRowBatches(
  deps: BotWorkHostReadDeps,
  rows: readonly BotWorkRow[],
  workspace: ReturnType<BotWorkRecordDeps['workspaces']>,
  mode: BotWorkReadMode = 'all'
): AsyncGenerator<BotWorkCheck[]> {
  return mergeAsyncBatches(
    [...groupBotWorkRowsByHost(rows).values()].map((hostRows) =>
      streamBotWorkHostRowBatches(deps, hostRows, workspace, mode)
    )
  )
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
  return applyOutcomes(deps, outcomes)
}
