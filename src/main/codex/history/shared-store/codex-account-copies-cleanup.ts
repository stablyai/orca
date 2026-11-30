import { join } from 'node:path'
import { findOpenFiles } from '../../../filesystem/open-file-check'
import { findFilesWithAcl } from '../../../filesystem/macos-file-acl'
import { distinctFolders } from '../bridges/codex-legacy-session-copy-writer-locks'
import { WRITER_LOCKS } from './codex-thread-writer-locks'
import { withTimeoutResult } from '../../../../shared/concurrency/promise-timeout-fallback'
import { addTally, emptyTally, type CopiesTally } from './codex-account-copies-tally'
import type { CopyCandidate, TrashedCopy } from './codex-account-copy-checks'
import type { CodexHistoryMoveOutcome } from '../../../telemetry/codex-history-move-telemetry'
import {
  killRecordedChildren,
  volumeVerdict,
  type CodexAccountCopiesWorker
} from './codex-account-copies-worker'
import type { CodexAccountCopiesResponse } from './codex-account-copies-worker-protocol'

// One launch reads at most this much of the copies and their originals, whole files only; the
// rest waits for later launches, so a heavy history costs a few idle minutes spread over runs.
const MAX_BYTES_PER_LAUNCH = 4 * 1024 ** 3
const MAX_MS_PER_LAUNCH = 3 * 60_000
const OVERSIZED_TURN_ODDS = 0.25
// The slowest disk a compare is given time for (5 MiB/s).
const SLOW_DISK_BYTES_PER_MS = (5 * 1024 * 1024) / 1000
const GAP_BETWEEN_HOMES_MS = 1_000
// Codex retries lock coordination every 50 ms: a pause after each hold lets a waiting one in.
const GAP_BETWEEN_HOLDS_MS = 100
// Codex gives up waiting on lock coordination after 30 s; a batch's renames take milliseconds.
const LOCK_HOLD_MS = 10_000
// The helper's own release wait; past it the move is stuck and its helper is killed.
const LOCK_SLACK_MS = 5_000
// One lock hold and one `lsof` per batch, so no process starts per file.
const BATCH = 128
// A step outside the locks that hasn't answered this long past its own deadline is on a hung disk.
const STEP_WAIT_MS = 60_000

/** Deletes leftover copies ~/.codex holds; null when nothing ran (Linux, or stopped). */
export async function cleanUpCodexAccountCopies(args: {
  homes: string[]
  storeHome: string
  /**
   * The home's move outcome this run, asked before each step; null once it is no longer shared or
   * a pass is due. Stuck homes (busy, refused, incomplete, failed) keep every file.
   */
  moveOutcome: (accountHome: string) => CodexHistoryMoveOutcome | null
  shouldStop: () => boolean
  worker: CodexAccountCopiesWorker
  findOpen?: typeof findOpenFiles
  findAcl?: typeof findFilesWithAcl
  /** The longest Codex's lock coordination is held for one batch, from asking for it on. */
  lockHoldMs?: number
  /** How long past that a move may take to answer before its lock helper is killed. */
  lockSlackMs?: number
  /** Waits between steps (after each lock hold, and between homes). */
  pause?: (ms: number) => Promise<void>
  /** How long a step outside the locks may run past its deadline before the run is abandoned. */
  stepWaitMs?: number
  /** True while a move may hold Codex's lock: only then does a stop wait for the run. */
  onHold?: (holding: boolean) => void
  /** Called after any batch deleted a copy, so a stop midway still refreshes disk usage. */
  onDeleted?: () => void
  platform?: NodeJS.Platform
  /** Where Orca keeps account homes: the worker confirms each home is one of them. */
  managedAccountsRoot: string
  /** Picks the first home (the rest follow in order) and oversized turns. */
  random?: () => number
}): Promise<(CopiesTally & { homes: number; maxHoldMs: number }) | null> {
  const platform = args.platform ?? process.platform
  if (platform !== 'darwin' && platform !== 'win32') {
    return null
  }
  const moved = (home: string): boolean => args.moveOutcome(home) === 'moved'
  const findOpen = args.findOpen ?? findOpenFiles
  // macOS: an ACL can let another user write without any mode bit, and lsof can't see them.
  const findAcl = async (paths: string[]): Promise<Set<string> | null> =>
    platform === 'darwin' ? (args.findAcl ?? findFilesWithAcl)(paths) : new Set()
  const lockHoldMs = args.lockHoldMs ?? LOCK_HOLD_MS
  const lockSlackMs = args.lockSlackMs ?? LOCK_SLACK_MS
  const stepWaitMs = args.stepWaitMs ?? STEP_WAIT_MS
  const pause =
    args.pause ??
    ((ms: number) =>
      new Promise<void>((resolve) => {
        setTimeout(resolve, ms).unref?.()
      }))
  // A step that never answers ends this launch's run (the worker too); the next launch puts back
  // whatever it left in the trash.
  const settle = async <T>(work: Promise<T>, by = Date.now()): Promise<{ value: T } | null> => {
    const result = await withTimeoutResult(work, Math.max(0, by - Date.now()) + stepWaitMs)
    if (result.ok) {
      return { value: result.value }
    }
    void args.worker.stop()
    return null
  }
  const total = { ...emptyTally(), homes: 0, maxHoldMs: 0 }
  const deadline = Date.now() + MAX_MS_PER_LAUNCH
  let bytesLeft = MAX_BYTES_PER_LAUNCH
  const warn = (answer: CodexAccountCopiesResponse, what: string): void => {
    console.warn(
      `[codex-account-history] Old copies were not ${what}:`,
      answer.ok ? answer.op : answer.message
    )
    total.error += 1
  }
  const random = args.random ?? Math.random
  const start = Math.floor(random() * args.homes.length)
  const homes = [...args.homes.slice(start), ...args.homes.slice(0, start)]
  // About one launch in four spends its budget on one pair larger than it, in the first home
  // that remembers one.
  let oversizedTurn = random() < OVERSIZED_TURN_ODDS

  /**
   * Checks one batch with no lock held, then has the worker hold the lock only for a cheap
   * re-check and the renames. Null: stop the run; 'skip-home': a check can't answer, so the home's
   * other batches wait for a later launch.
   */
  const moveBatch = async (
    accountHome: string,
    listedBatch: CopyCandidate[],
    lockFolders: string[]
  ): Promise<TrashedCopy[] | 'skip-home' | null> => {
    // macOS: an ACL can let another user write without any mode bit, and lsof can't see them.
    const aclProbe = await settle(findAcl(listedBatch.map((copy) => copy.copy)))
    if (!aclProbe || args.shouldStop()) {
      return null
    }
    const withAcl = aclProbe.value
    if (!withAcl) {
      total.open += listedBatch.length
      return 'skip-home'
    }
    const unshared = listedBatch.filter((copy) => !withAcl.has(copy.copy))
    total.open += listedBatch.length - unshared.length
    // Before the lock, so Codex never waits on it: the copy's key, rechecked under the lock,
    // shows nothing wrote to it since. A process that opened it meanwhile without writing is
    // found by the open check before the delete.
    const paths = unshared.map((copy) => copy.copy)
    const probe = await settle(findOpen(paths, { shouldStop: args.shouldStop }))
    if (!probe || args.shouldStop()) {
      return null
    }
    const open = probe.value
    if (!open) {
      total.open += unshared.length
      return 'skip-home'
    }
    const batch = unshared.filter((copy) => !open.has(copy.copy))
    total.open += unshared.length - batch.length
    if (batch.length === 0) {
      return []
    }
    if (!moved(accountHome)) {
      total.busy += batch.length
      return 'skip-home'
    }
    const helperPid = new Int32Array(new SharedArrayBuffer(4))
    args.onHold?.(true)
    try {
      const answer = await withTimeoutResult(
        args.worker.call({
          op: 'trash',
          accountHome,
          copies: batch,
          lockFolders,
          holdMs: lockHoldMs,
          helperPid
        }),
        lockHoldMs + lockSlackMs
      )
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
    } finally {
      args.onHold?.(false)
      await pause(GAP_BETWEEN_HOLDS_MS)
    }
  }

  /** Compares, checks and deletes (or puts back) one batch's trashed copies; false: stop. */
  const settleBatch = async (
    accountHome: string,
    trashed: TrashedCopy[],
    bytes: number
  ): Promise<boolean> => {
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
    const compared = compareAnswer.value
    if (!compared.ok || compared.op !== 'compare') {
      // A failed answer carries no count of what it read: the batch's whole size is charged.
      bytesLeft = Math.max(0, bytesLeft - bytes)
      warn(compared, 'compared')
      return true
    }
    addTally(total, compared.tally)
    bytesLeft = Math.max(0, bytesLeft - compared.bytesRead)
    if (compared.passed.length === 0) {
      return true
    }
    const paths = compared.passed.map((copy) => copy.trashed)
    const probe = await settle(findOpen(paths, { shouldStop: args.shouldStop }))
    const aclProbe = probe?.value ? await settle(findAcl(paths)) : { value: null }
    if (!probe || !aclProbe || args.shouldStop()) {
      return false
    }
    const open = probe.value
    const withAcl = aclProbe.value
    // A home no longer moved, or checks that can't answer, clear nothing: every copy goes back.
    const stillMoved = moved(accountHome)
    const clear = (path: string): boolean =>
      stillMoved && !!open && !!withAcl && !open.has(path) && !withAcl.has(path)
    const finishAnswer = await settle(
      args.worker.call({
        op: 'finish',
        accountHome,
        remove: compared.passed.filter((copy) => clear(copy.trashed)),
        back: compared.passed.filter((copy) => !clear(copy.trashed)),
        backAs: stillMoved ? 'open' : 'busy'
      })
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
      warn(finished, 'deleted')
      return true
    }
    addTally(total, finished.tally)
    return true
  }

  for (const accountHome of homes) {
    if (args.shouldStop()) {
      return null
    }
    if (!moved(accountHome)) {
      continue
    }
    if (bytesLeft === 0 || Date.now() > deadline) {
      // Later homes wait for a later launch.
      break
    }
    // Both the copies' and the originals' volumes: a remote writer is invisible to the open
    // checks, and coarse timestamps can hide a same-size rewrite from the keys.
    // On the worker: its probes (PowerShell on Windows) never start on main.
    const checked = await volumeVerdict(args.worker, [args.storeHome, accountHome], settle)
    if (!checked || args.shouldStop()) {
      return null
    }
    if (checked.verdict !== 'ok') {
      total[checked.verdict === 'volume-type' ? 'stuckVolumeType' : 'stuckNetworkVolume'] += 1
      continue
    }
    const listAnswer = await settle(
      args.worker.call({
        op: 'list',
        accountHome,
        storeHome: args.storeHome,
        managedAccountsRoot: args.managedAccountsRoot,
        maxBytes: bytesLeft,
        launchBytes: MAX_BYTES_PER_LAUNCH,
        oversizedTurn,
        deadline
      }),
      deadline
    )
    if (!listAnswer || args.shouldStop()) {
      return null
    }
    const listed = listAnswer.value
    if (!listed.ok || listed.op !== 'list') {
      warn(listed, 'listed')
      continue
    }
    total.homes += 1
    addTally(total, listed.tally)
    oversizedTurn &&= !listed.candidates.some((copy) => 2 * copy.size > MAX_BYTES_PER_LAUNCH)
    // The account's lock folder is linked to the store's once its history moved: one folder.
    const folders = await settle(
      distinctFolders([join(args.storeHome, WRITER_LOCKS), join(accountHome, WRITER_LOCKS)])
    )
    if (!folders) {
      return null
    }
    // Home-relative folders this launch moved copies out of: the only ones pruned.
    const touched = new Set<string>()
    for (let at = 0; at < listed.candidates.length; at += BATCH) {
      if (args.shouldStop()) {
        return null
      }
      const batch = listed.candidates.slice(at, at + BATCH)
      if (!moved(accountHome) || Date.now() > deadline) {
        total.deferred += listed.candidates.length - at
        break
      }
      const trashed = await moveBatch(accountHome, batch, folders.value)
      if (!trashed) {
        return null
      }
      if (trashed === 'skip-home') {
        total.deferred += listed.candidates.length - at - batch.length
        break
      }
      for (const copy of trashed) {
        touched.add(copy.from.split('/').slice(0, -1).join('/'))
      }
      const bytes = batch.reduce((sum, copy) => sum + 2 * copy.size, 0)
      if (trashed.length > 0 && !(await settleBatch(accountHome, trashed, bytes))) {
        return null
      }
    }
    // Once per home and outside the locks: the touched folders and the trash, if empty.
    if (
      touched.size + listed.tally.restored > 0 &&
      !args.shouldStop() &&
      !(await settle(args.worker.call({ op: 'prune', accountHome, folders: [...touched] })))
    ) {
      return null
    }
    await pause(GAP_BETWEEN_HOMES_MS)
  }
  return total
}
