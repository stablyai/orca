import { withTimeoutResult } from '#shared/concurrency/promise-timeout-fallback'
import type { CopiesCleanupPass } from './codex-account-copies-cleanup-pass'
import { addTally } from './codex-account-copies-tally'
import type { ComparedCopy, CopyCandidate, TrashedCopy } from './codex-account-copy-checks'
import { killRecordedChildren } from './codex-account-copies-worker'
import type { CodexAccountCopiesResponse } from './codex-account-copies-worker-protocol'

// The slowest disk a compare is given time for (5 MiB/s).
const SLOW_DISK_BYTES_PER_MS = (5 * 1024 * 1024) / 1000
// Codex retries lock coordination every 50 ms: a pause after each hold lets a waiting one in.
const GAP_BETWEEN_HOLDS_MS = 100
// Codex gives up waiting on lock coordination after 30 s; a batch's renames take milliseconds.
const LOCK_HOLD_MS = 10_000
// The helper's own release wait; past it the move is stuck and its helper is killed.
const LOCK_SLACK_MS = 5_000

// The steps below read answers without waiting, so nothing can change between a check and the move
// or delete it allows.

/** The copies a check didn't find in use; null when it couldn't answer. */
function leaveOutUsed(
  { total }: CopiesCleanupPass,
  copies: CopyCandidate[],
  used: Set<string> | null
): CopyCandidate[] | null {
  const unused = used ? copies.filter((copy) => !used.has(copy.copy)) : null
  total.open += copies.length - (unused?.length ?? 0)
  return unused
}

type WorkerAnswer = Awaited<ReturnType<typeof withTimeoutResult<CodexAccountCopiesResponse>>>

/** What the worker moved into the trash; null: stop the run. */
function readTrashAnswer(
  { args, total, warn }: CopiesCleanupPass,
  answer: WorkerAnswer,
  helperPid: Int32Array
): TrashedCopy[] | null {
  if (!answer.ok) {
    // A rename stuck on a hung disk: killing the helper lets go of the lock now, so Codex
    // never waits on it. A rename that still lands later loses nothing; the next launch puts
    // it back.
    killRecordedChildren(helperPid)
    void args.worker.stop()
    return null
  }
  const trashed = answer.value
  if (!trashed.ok || trashed.op !== 'trash') {
    // Also a stop's answer, which can come while a rename is still blocked: the helper goes,
    // so the lock never outlives a worker that can't let go of it.
    killRecordedChildren(helperPid)
    warn(trashed, 'moved')
    return []
  }
  addTally(total, trashed.tally)
  if (trashed.heldMs !== null) {
    total.maxHoldMs = Math.max(total.maxHoldMs, trashed.heldMs)
  }
  return trashed.trashed
}

/**
 * Checks one batch with no lock held, then has the worker hold the lock only for a cheap
 * re-check and the renames. Null: stop the run; 'skip-home': a check can't answer, so the home's
 * other batches wait for a later launch.
 */
export async function moveBatch(
  pass: CopiesCleanupPass,
  accountHome: string,
  listedBatch: CopyCandidate[],
  lockFolders: string[]
): Promise<TrashedCopy[] | 'skip-home' | null> {
  const { args, settle } = pass
  // macOS: an ACL can let another user write without any mode bit, and lsof can't see them.
  const aclProbe = await settle(pass.findAcl(listedBatch.map((copy) => copy.copy)))
  if (!aclProbe || args.shouldStop()) {
    return null
  }
  const unshared = leaveOutUsed(pass, listedBatch, aclProbe.value)
  if (!unshared) {
    return 'skip-home'
  }
  // Before the lock, so Codex never waits on it: the copy's key, rechecked under the lock,
  // shows nothing wrote to it since. A process that opened it meanwhile without writing is
  // found by the open check before the delete.
  const paths = unshared.map((copy) => copy.copy)
  const probe = await settle(
    pass.findOpen(paths, { shouldStop: args.shouldStop, signal: args.stopSignal })
  )
  if (!probe || args.shouldStop()) {
    return null
  }
  const batch = leaveOutUsed(pass, unshared, probe.value)
  if (!batch) {
    return 'skip-home'
  }
  if (batch.length === 0) {
    return []
  }
  if (!pass.isMoved(accountHome)) {
    pass.total.busy += batch.length
    return 'skip-home'
  }
  const holdMs = args.lockHoldMs ?? LOCK_HOLD_MS
  const helperPid = new Int32Array(new SharedArrayBuffer(4))
  args.onHold?.(true)
  try {
    const answer = await withTimeoutResult(
      args.worker.call({ op: 'trash', accountHome, copies: batch, lockFolders, holdMs, helperPid }),
      holdMs + (args.lockSlackMs ?? LOCK_SLACK_MS)
    )
    return readTrashAnswer(pass, answer, helperPid)
  } finally {
    args.onHold?.(false)
    await pass.pause(GAP_BETWEEN_HOLDS_MS)
  }
}

/** The copies shown to match their originals; charges what the compare read. */
function readCompareAnswer(
  pass: CopiesCleanupPass,
  compared: CodexAccountCopiesResponse,
  bytes: number
): ComparedCopy[] {
  if (!compared.ok || compared.op !== 'compare') {
    // A failed answer carries no count of what it read: the batch's whole size is charged.
    pass.bytesLeft = Math.max(0, pass.bytesLeft - bytes)
    pass.warn(compared, 'compared')
    return []
  }
  addTally(pass.total, compared.tally)
  pass.bytesLeft = Math.max(0, pass.bytesLeft - compared.bytesRead)
  return compared.passed
}

/** The worker's last order for a batch: what to delete, and what to put back. */
function finishRequest(
  pass: CopiesCleanupPass,
  accountHome: string,
  passed: ComparedCopy[],
  open: Set<string> | null,
  withAcl: Set<string> | null
) {
  // A home no longer moved, or checks that can't answer, clear nothing: every copy goes back.
  const stillMoved = pass.isMoved(accountHome)
  const clear = ({ trashed, original }: ComparedCopy): boolean =>
    stillMoved &&
    !!open &&
    !!withAcl &&
    ![trashed, original].some((path) => open.has(path)) &&
    !withAcl.has(trashed)
  return {
    op: 'finish' as const,
    accountHome,
    remove: passed.filter(clear),
    back: passed.filter((copy) => !clear(copy)),
    backAs: stillMoved ? ('open' as const) : ('busy' as const)
  }
}

/** Compares, checks and deletes (or puts back) one batch's trashed copies; false: stop. */
export async function settleBatch(
  pass: CopiesCleanupPass,
  accountHome: string,
  trashed: TrashedCopy[],
  bytes: number
): Promise<boolean> {
  const { args, deadline, settle } = pass
  // Whole files can't stop midway: a slow disk gets the time their bytes need, so a large
  // compare finishes instead of being cut off and started over next launch.
  const compareAnswer = await settle(
    args.worker.call({
      op: 'compare',
      accountHome,
      storeHome: args.storeHome,
      copies: trashed,
      deadline
    }),
    Math.max(deadline, Date.now() + bytes / SLOW_DISK_BYTES_PER_MS)
  )
  if (!compareAnswer || args.shouldStop()) {
    return false
  }
  const passed = readCompareAnswer(pass, compareAnswer.value, bytes)
  if (passed.length === 0) {
    return true
  }
  const paths = passed.map((copy) => copy.trashed)
  // macOS: the originals too, as a writer's shared mapping can change one without changing its
  // key. Not on Windows, where the exclusive-open check could fail a starting Codex.
  const originals = pass.platform === 'darwin' ? passed.map((copy) => copy.original) : []
  const probe = await settle(
    pass.findOpen([...paths, ...originals], {
      shouldStop: args.shouldStop,
      signal: args.stopSignal
    })
  )
  const aclProbe = probe?.value ? await settle(pass.findAcl(paths)) : { value: null }
  if (!probe || !aclProbe || args.shouldStop()) {
    return false
  }
  const finishAnswer = await settle(
    args.worker.call(finishRequest(pass, accountHome, passed, probe.value, aclProbe.value))
  )
  const finished = finishAnswer?.value
  // Also when the answer is lost (a stop or a timeout cut it short): files it may have deleted
  // still leave disk usage.
  if (!finished?.ok || (finished.op === 'finish' && finished.tally.deleted > 0)) {
    args.onDeleted?.()
  }
  if (!finished || args.shouldStop()) {
    return false
  }
  if (!finished.ok || finished.op !== 'finish') {
    pass.warn(finished, 'deleted')
    return true
  }
  addTally(pass.total, finished.tally)
  return true
}
