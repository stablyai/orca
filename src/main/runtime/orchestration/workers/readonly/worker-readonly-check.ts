import { z } from 'zod'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { lazyZodSchema } from '../../../../../shared/schema/lazy-zod-schema'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import { parseObjectPayload } from '../../../rpc/methods/orchestration/messaging/message-payload'
import type { OrchestrationDb } from '../../db/orchestration-db'
import {
  anotherWorkerUsedWorktree,
  readDispatchWorktreeId
} from '../../db/worker-dispatch/worker-created-worktrees'
import { OrchestrationError } from '../../orchestration-error'
import {
  captureWorktreeSnapshot,
  compareWorktreeSnapshots,
  WorktreeSnapshotSchema,
  type WorktreeViolation
} from './worktree-snapshot'

const MAX_STORED_ENTRIES = 1_000

const BaselineSchema = lazyZodSchema(() =>
  z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('git'), snapshot: WorktreeSnapshotSchema }),
    z.object({ kind: z.literal('shared-worktree') }),
    z.object({ kind: z.literal('non-git') }),
    z.object({ kind: z.literal('remote-host'), hostId: z.string() }),
    z.object({ kind: z.literal('unavailable'), reason: z.string() })
  ])
)

const StartOptionsSchema = lazyZodSchema(() =>
  z.object({ readonly: z.literal(true), readonlyBaseline: BaselineSchema.optional() })
)

type Baseline = z.infer<typeof BaselineSchema>
type ReadOnlyStartOptions = z.infer<typeof StartOptionsSchema>
type UnverifiedStatus =
  | 'shared_worktree_unverified'
  | 'non_git'
  | 'remote_host_unverified'
  | 'unavailable'

type ReadOnlyStartReceipt = {
  gitSnapshot: 'enabled' | 'pending' | UnverifiedStatus
  detail: string
}

type ReadOnlyVerification =
  | { status: 'clean'; gitIgnoredExcluded: true }
  | {
      status: 'violation'
      gitIgnoredExcluded: true
      readonlyViolation: WorktreeViolation
      reason?: string
    }
  | { status: UnverifiedStatus; reason: string }

type ReadOnlyRuntime = Pick<OrcaRuntimeService, 'resolveRuntimeFileTarget'>

const launches = new Map<string, Promise<void>>()

function readStartOptions(db: OrchestrationDb, dispatchId: string): ReadOnlyStartOptions | null {
  const worker = db.getWorkerDispatch(dispatchId)
  return worker
    ? (StartOptionsSchema.safeParse(JSON.parse(worker.start_options)).data ?? null)
    : null
}

export function isReadOnlyWorker(db: OrchestrationDb, dispatchId: string | undefined): boolean {
  return dispatchId !== undefined && readStartOptions(db, dispatchId) !== null
}

export function readOnlyStartOptions(
  db: OrchestrationDb,
  start: { requested?: boolean; continues?: string; sharesCoordinatorWorktree: boolean }
): ReadOnlyStartOptions | undefined {
  if (!(start.requested ?? isReadOnlyWorker(db, start.continues))) {
    return undefined
  }
  return start.sharesCoordinatorWorktree
    ? { readonly: true, readonlyBaseline: { kind: 'shared-worktree' } }
    : { readonly: true }
}

// The first baseline stays: a later brief fetch may come after the worker's first edit.
function recordBaseline(db: OrchestrationDb, dispatchId: string, baseline: Baseline): void {
  db.db
    .prepare(
      `UPDATE worker_dispatches
          SET start_options = json_set(start_options, '$.readonlyBaseline', json(?))
        WHERE dispatch_id = ? AND json_type(start_options, '$.readonlyBaseline') IS NULL`
    )
    .run(JSON.stringify(baseline), dispatchId)
}

export function refuseRemoteReadOnlyStart(
  db: OrchestrationDb,
  params: { on?: string; readonly?: boolean; retryOf?: string }
): void {
  if (params.on && (params.readonly || isReadOnlyWorker(db, params.retryOf))) {
    throw new OrchestrationError(
      'capability_unsupported',
      '--readonly is currently supported only for workers on this computer, not for --on paired servers. No effects were applied.',
      { effectsApplied: false }
    )
  }
}

/** An agent can be up and fetching its brief before the launch has recorded its new worktree. */
export async function holdReadOnlyBriefUntilLaunched<
  T extends { setupReceipt: { state: string; startupPolicy: string } }
>(db: OrchestrationDb, dispatchId: string, launch: () => Promise<T>): Promise<T> {
  if (!isReadOnlyWorker(db, dispatchId)) {
    return launch()
  }
  const launched = Promise.withResolvers<void>()
  launches.set(dispatchId, launched.promise)
  try {
    const placed = await launch()
    const { state, startupPolicy } = placed.setupReceipt
    if (state === 'running' && startupPolicy === 'start-immediately') {
      recordBaseline(db, dispatchId, {
        kind: 'unavailable',
        reason: 'Setup was still changing the worktree when the worker started.'
      })
    }
    return placed
  } finally {
    launches.delete(dispatchId)
    launched.resolve()
  }
}

/** Call before every release of a brief, so the worker cannot act on its task first. */
export async function ensureReadOnlyBaseline(
  runtime: ReadOnlyRuntime,
  db: OrchestrationDb,
  dispatchId: string
): Promise<void> {
  if (!isReadOnlyWorker(db, dispatchId)) {
    return
  }
  await launches.get(dispatchId)
  if (readStartOptions(db, dispatchId)?.readonlyBaseline) {
    return
  }
  const observed = await observeWorktree(runtime, db, dispatchId)
  const tooBig = observed.kind === 'git' && observed.snapshot.entries.length > MAX_STORED_ENTRIES
  recordBaseline(
    db,
    dispatchId,
    tooBig
      ? {
          kind: 'unavailable',
          reason: `The worktree already had more than ${MAX_STORED_ENTRIES} changed files.`
        }
      : observed
  )
}

async function observeWorktree(
  runtime: ReadOnlyRuntime,
  db: OrchestrationDb,
  dispatchId: string
): Promise<Baseline> {
  const worktreeId = readDispatchWorktreeId(db, dispatchId)
  try {
    if (worktreeId === null) {
      throw new Error('The workspace was not recorded.')
    }
    const target = await runtime.resolveRuntimeFileTarget(`id:${worktreeId}`)
    if (target.executionHostId !== LOCAL_EXECUTION_HOST_ID) {
      return { kind: 'remote-host', hostId: target.executionHostId }
    }
    const snapshot = await captureWorktreeSnapshot(target.worktree.path)
    return snapshot ? { kind: 'git', snapshot } : { kind: 'non-git' }
  } catch (error) {
    return { kind: 'unavailable', reason: error instanceof Error ? error.message : String(error) }
  }
}

export function withReadOnlyReceipt(
  db: OrchestrationDb,
  dispatchId: string,
  receipt: unknown
): unknown {
  const options = readStartOptions(db, dispatchId)
  return options && receipt && typeof receipt === 'object'
    ? { ...receipt, readonly: startReceipt(db, dispatchId, options.readonlyBaseline) }
    : receipt
}

function startReceipt(
  db: OrchestrationDb,
  dispatchId: string,
  baseline: Baseline | undefined
): ReadOnlyStartReceipt {
  const checked: Baseline | undefined = anotherWorkerUsedWorktree(db, dispatchId)
    ? { kind: 'shared-worktree' }
    : baseline
  if (!checked || checked.kind === 'git') {
    return {
      gitSnapshot: checked ? 'enabled' : 'pending',
      detail:
        'The worker is told not to change files, but its tools are not blocked. Orca compares the ' +
        'Git worktree when it reports and lists any changes; Git-ignored files are not checked.'
    }
  }
  const { status, reason } = unverified(checked)
  return {
    gitSnapshot: status,
    detail: `The worker is told not to change files, but its tools are not blocked and Orca cannot check for changes: ${reason}`
  }
}

function unverified(baseline: Exclude<Baseline, { kind: 'git' }>): {
  status: UnverifiedStatus
  reason: string
} {
  switch (baseline.kind) {
    case 'shared-worktree':
      return {
        status: 'shared_worktree_unverified',
        reason: 'Another agent used the same worktree, so a change could be theirs.'
      }
    case 'non-git':
      return { status: 'non_git', reason: 'The workspace is not a Git worktree.' }
    case 'remote-host':
      return {
        status: 'remote_host_unverified',
        reason: `The workspace is on another host (${baseline.hostId}).`
      }
    case 'unavailable':
      return { status: 'unavailable', reason: baseline.reason }
  }
}

/** Only a read-only worker's `worker_done` waits; other mail must route and insert in one turn. */
export function verifyReadOnlyReport<T extends { type?: string; payload?: string }>(
  runtime: ReadOnlyRuntime,
  db: OrchestrationDb,
  params: T
): T | Promise<T> {
  if (params.type !== 'worker_done') {
    return params
  }
  const { readonlyVerification: claimed, ...report } = parseObjectPayload(params.payload ?? null)
  const { dispatchId } = report
  const options = typeof dispatchId === 'string' ? readStartOptions(db, dispatchId) : null
  if (typeof dispatchId !== 'string' || !options) {
    return claimed === undefined ? params : { ...params, payload: JSON.stringify(report) }
  }
  return verifyWorktree(runtime, db, dispatchId, options.readonlyBaseline).then(
    (readonlyVerification) => ({
      ...params,
      payload: JSON.stringify({ ...report, readonlyVerification })
    })
  )
}

async function verifyWorktree(
  runtime: ReadOnlyRuntime,
  db: OrchestrationDb,
  dispatchId: string,
  baseline: Baseline | undefined
): Promise<ReadOnlyVerification> {
  if (!baseline) {
    return unverified({
      kind: 'unavailable',
      reason: 'The worktree was not recorded before the worker got its task.'
    })
  }
  if (baseline.kind !== 'git') {
    return unverified(baseline)
  }
  const current = await observeWorktree(runtime, db, dispatchId)
  // Read after the capture, so a worker that joined during it is seen.
  if (anotherWorkerUsedWorktree(db, dispatchId)) {
    return unverified({ kind: 'shared-worktree' })
  }
  if (current.kind !== 'git') {
    return unverified(current)
  }
  const comparison = compareWorktreeSnapshots(baseline.snapshot, current.snapshot)
  const reason = comparison.unverified.length
    ? `${comparison.unverified.length} changed path(s) could not be compared, such as ${JSON.stringify(comparison.unverified[0])}.`
    : undefined
  if (comparison.violation) {
    return {
      status: 'violation',
      gitIgnoredExcluded: true,
      readonlyViolation: comparison.violation,
      ...(reason ? { reason } : {})
    }
  }
  return reason
    ? unverified({ kind: 'unavailable', reason })
    : { status: 'clean', gitIgnoredExcluded: true }
}
