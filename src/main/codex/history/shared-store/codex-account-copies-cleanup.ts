import { join } from 'node:path'
import { findOpenFiles } from '../../../filesystem/open-file-check'
import { findFilesWithAcl } from '../../../filesystem/macos-file-acl'
import { checkVolume, type VolumeVerdict } from '../../../filesystem/local-volume-check'
import { distinctFolders } from '../bridges/codex-legacy-session-copy-writer-locks'
import { holdThreadLockFolders, WRITER_LOCKS } from './codex-thread-writer-locks'
import { withTimeoutResult } from '../../../../shared/concurrency/promise-timeout-fallback'
import { addTally, emptyTally, type CopiesTally } from './codex-account-copies-tally'
import type { CopyCandidate, TrashedCopy } from './codex-account-copy-checks'
import type { CodexHistoryMoveOutcome } from '../../../telemetry/codex-history-move-telemetry'
import type { CodexAccountCopiesWorker } from './codex-account-copies-worker'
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
  /** Holds Codex's lock coordination in these folders; null when it can't be taken. */
  holdLocks?: typeof holdThreadLockFolders
  findAcl?: typeof findFilesWithAcl
  /** Where a folder lives: only `ok` (local, fine timestamps) is cleaned; null when unknown. */
  volume?: typeof checkVolume
  /** The longest Codex's lock coordination is held for one batch, from asking for it on. */
  lockHoldMs?: number
  /** Waits between steps (after each lock hold, and between homes). */
  pause?: (ms: number) => Promise<void>
  /** How long a step outside the locks may run past its deadline before the run is abandoned. */
  stepWaitMs?: number
  /** Called after any batch deleted a copy, so a stop midway still refreshes disk usage. */
  onDeleted?: () => void
  platform?: NodeJS.Platform
  /** Where Orca keeps account homes: the worker confirms each home is one of them. */
  managedAccountsRoot: string
  /** Picks the first home (the rest follow in order) and oversized turns. */
  random?: () => number
}): Promise<(CopiesTally & { homes: number }) | null> {
  const platform = args.platform ?? process.platform
  if (platform !== 'darwin' && platform !== 'win32') {
    return null
  }
  const moved = (home: string): boolean => args.moveOutcome(home) === 'moved'
  const findOpen = args.findOpen ?? findOpenFiles
  const holdLocks = args.holdLocks ?? holdThreadLockFolders
  // macOS: an ACL can let another user write without any mode bit, and lsof can't see them.
  const findAcl = async (paths: string[]): Promise<Set<string> | null> =>
    platform === 'darwin' ? (args.findAcl ?? findFilesWithAcl)(paths) : new Set()
  const lockHoldMs = args.lockHoldMs ?? LOCK_HOLD_MS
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
  const total = { ...emptyTally(), homes: 0 }
  const deadline = Date.now() + MAX_MS_PER_LAUNCH
  let bytesLeft = MAX_BYTES_PER_LAUNCH
  const warn = (answer: CodexAccountCopiesResponse, what: string): void => {
    console.warn(
      `[codex-account-history] Old copies were not ${what}:`,
      answer.ok ? answer.op : answer.message
    )
    total.error += 1
  }
  const volume = args.volume ?? checkVolume
  const storeVolume = volume(args.storeHome, args.shouldStop)
  // Unknown counts as a network volume: nothing on it is touched.
  const worst = (verdicts: (VolumeVerdict | null)[]): VolumeVerdict =>
    verdicts.includes(null) || verdicts.includes('network')
      ? 'network'
      : verdicts.includes('volume-type')
        ? 'volume-type'
        : 'ok'
  const random = args.random ?? Math.random
  const start = Math.floor(random() * args.homes.length)
  const homes = [...args.homes.slice(start), ...args.homes.slice(0, start)]

  /**
   * Holds the lock for one batch and renames its copies into the trash. Null: stop the run;
   * 'skip-home': the ACL or open check can't answer, so the home's other batches wait for a later launch.
   */
  const moveBatch = async (
    accountHome: string,
    listedBatch: CopyCandidate[],
    lockFolders: string[]
  ): Promise<TrashedCopy[] | 'skip-home' | null> => {
    // Checked before the hold too, so a copy with an ACL is never moved or read; checked again
    // before the delete. Codex never waits on it.
    const aclProbe = await settle(findAcl(listedBatch.map((copy) => copy.copy)))
    if (!aclProbe) {
      return null
    }
    const withAcl = aclProbe.value
    if (!withAcl) {
      total.open += listedBatch.length
      return 'skip-home'
    }
    const batch = listedBatch.filter((copy) => !withAcl.has(copy.copy))
    total.open += listedBatch.length - batch.length
    if (args.shouldStop()) {
      return null
    }
    if (batch.length === 0) {
      return []
    }
    // The hold's limit runs from asking for it, so a slow helper start counts against it too.
    const releaseBy = Date.now() + lockHoldMs
    const taking = holdLocks(lockFolders)
    const held = await withTimeoutResult(taking, lockHoldMs)
    const hold = held.ok ? held.value : null
    if (!held.ok) {
      // A hold that still arrives later is let go at once.
      void taking.then((late) => late?.release()).catch(() => {})
    }
    if (!hold) {
      total.busy += batch.length
      await pause(GAP_BETWEEN_HOLDS_MS)
      return []
    }
    let stuck = false
    try {
      if (args.shouldStop()) {
        return null
      }
      if (Date.now() >= releaseBy) {
        total.deferred += batch.length
        return []
      }
      // While coordination is held no Codex can take a thread lock, so the open check and the
      // renames that follow see every writer that matters: none can start meanwhile.
      const probe = await withTimeoutResult(
        findOpen(
          batch.map((copy) => copy.copy),
          { shouldStop: args.shouldStop }
        ),
        Math.max(0, releaseBy - Date.now())
      )
      if (!probe.ok) {
        stuck = true
        return null
      }
      const open = probe.value
      if (args.shouldStop()) {
        return null
      }
      if (!open) {
        total.open += batch.length
        return 'skip-home'
      }
      if (!hold.stillHeld() || !moved(accountHome)) {
        total.busy += batch.length
        return 'skip-home'
      }
      const closed = batch.filter((copy) => !open.has(copy.copy))
      total.open += batch.length - closed.length
      const timeLeft = releaseBy - Date.now()
      if (closed.length === 0) {
        return []
      }
      if (timeLeft <= 0) {
        total.deferred += closed.length
        return []
      }
      const answer = await withTimeoutResult(
        args.worker.call({ op: 'trash', accountHome, copies: closed, lockFolders }),
        timeLeft
      )
      if (!answer.ok) {
        // A rename stuck on a hung disk: the locks go now, so Codex never waits on it. A rename
        // that still lands later loses nothing; the next launch puts it back.
        stuck = true
        return null
      }
      const trashed = answer.value
      if (!trashed.ok || trashed.op !== 'trash') {
        warn(trashed, 'moved')
        return []
      }
      addTally(total, trashed.tally)
      return trashed.trashed
    } finally {
      if (stuck) {
        // Ended first, so a rename still under way can't start the next one after the release.
        void args.worker.stop()
      }
      // Past the limit the helper is killed rather than awaited.
      await hold.release(Math.max(0, releaseBy - Date.now()))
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
      args.worker.call({ op: 'compare', accountHome, copies: trashed, deadline }),
      Math.max(deadline, Date.now() + bytes / SLOW_DISK_BYTES_PER_MS)
    )
    if (!compareAnswer || args.shouldStop()) {
      return false
    }
    const compared = compareAnswer.value
    if (!compared.ok || compared.op !== 'compare') {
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
    const checked = await settle(
      Promise.all([storeVolume, volume(accountHome, args.shouldStop)]).then((verdicts) =>
        worst(verdicts)
      )
    )
    if (!checked || args.shouldStop()) {
      return null
    }
    if (checked.value !== 'ok') {
      total[checked.value === 'volume-type' ? 'stuckVolumeType' : 'stuckNetworkVolume'] += 1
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
        // About one launch in four, the first home spends it all on one pair larger than the budget.
        oversizedTurn: accountHome === homes[0] && random() < OVERSIZED_TURN_ODDS,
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
    // The account's lock folder is linked to the store's once its history moved: one folder.
    const folders = await settle(
      distinctFolders([join(args.storeHome, WRITER_LOCKS), join(accountHome, WRITER_LOCKS)])
    )
    if (!folders) {
      return null
    }
    let trashedHere = 0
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
      trashedHere += trashed.length
      const bytes = batch.reduce((sum, copy) => sum + 2 * copy.size, 0)
      if (trashed.length > 0 && !(await settleBatch(accountHome, trashed, bytes))) {
        return null
      }
    }
    // Once per home and outside the locks: empty folders only, so Codex never waits on the walk.
    if (
      trashedHere > 0 &&
      !args.shouldStop() &&
      !(await settle(args.worker.call({ op: 'prune', accountHome, storeHome: args.storeHome })))
    ) {
      return null
    }
    await pause(GAP_BETWEEN_HOMES_MS)
  }
  return total
}
