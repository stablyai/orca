import { join } from 'node:path'
import { canFindOpenFiles } from '../../../filesystem/open-file-check'
import type { VolumeVerdict } from '../../../filesystem/local-volume-check'
import type { CleanUpCopiesArgs } from './codex-account-copies-cleanup-args'
import { distinctFolders } from '../bridges/codex-legacy-session-copy-writer-locks'
import { WRITER_LOCKS } from './codex-thread-writer-locks'
import { moveBatch, settleBatch } from './codex-account-copies-cleanup-batch'
import {
  createCopiesCleanupPass,
  MAX_BYTES_PER_LAUNCH,
  type CopiesCleanupPass
} from './codex-account-copies-cleanup-pass'
import { addTally, type CopiesTally } from './codex-account-copies-tally'
import type { CopyCandidate } from './codex-account-copy-checks'
import { volumeVerdict } from './codex-account-copies-worker'
import type { CodexAccountCopiesResponse } from './codex-account-copies-worker-protocol'

const OVERSIZED_TURN_ODDS = 0.25
const GAP_BETWEEN_HOMES_MS = 1_000
// One lock hold and one `lsof` per batch, so no process starts per file.
const BATCH = 128

type HomeListing = { candidates: CopyCandidate[]; restored: number }

/** False when copies on this kind of volume can't be checked safely. */
function isUsableVolume({ total }: CopiesCleanupPass, verdict: VolumeVerdict | null): boolean {
  if (verdict !== 'ok') {
    total[verdict === 'volume-type' ? 'stuckVolumeType' : 'stuckNetworkVolume'] += 1
  }
  return verdict === 'ok'
}

/** Null when the worker couldn't list the home. */
function readListing(
  { total, warn }: CopiesCleanupPass,
  listed: CodexAccountCopiesResponse
): HomeListing | null {
  if (!listed.ok || listed.op !== 'list') {
    warn(listed, 'listed')
    return null
  }
  total.homes += 1
  addTally(total, listed.tally)
  return { candidates: listed.candidates, restored: listed.tally.restored }
}

/**
 * Moves, compares and deletes a home's copies batch by batch, then prunes the folders they left;
 * false: stop the run.
 */
async function cleanUpListed(
  pass: CopiesCleanupPass,
  accountHome: string,
  { candidates, restored }: HomeListing,
  lockFolders: string[]
): Promise<boolean> {
  const { args, settle, total } = pass
  // Home-relative; only these are pruned.
  const touched = new Set<string>()
  for (let at = 0; at < candidates.length; at += BATCH) {
    if (args.shouldStop()) {
      return false
    }
    const batch = candidates.slice(at, at + BATCH)
    if (!pass.isMoved(accountHome) || Date.now() > pass.deadline) {
      total.deferred += candidates.length - at
      break
    }
    const trashed = await moveBatch(pass, accountHome, batch, lockFolders)
    if (!trashed) {
      return false
    }
    if (trashed === 'skip-home') {
      total.deferred += candidates.length - at - batch.length
      break
    }
    for (const copy of trashed) {
      touched.add(copy.from.split('/').slice(0, -1).join('/'))
    }
    const bytes = batch.reduce((sum, copy) => sum + 2 * copy.size, 0)
    if (trashed.length > 0 && !(await settleBatch(pass, accountHome, trashed, bytes))) {
      return false
    }
  }
  // Once per home and outside the locks: the touched folders and the trash, if empty.
  // Sent from here: a wait after the home's last check could prune a home that moved meanwhile.
  return !(
    touched.size + restored > 0 &&
    !args.shouldStop() &&
    !(await settle(args.worker.call({ op: 'prune', accountHome, folders: [...touched] })))
  )
}

/** False: stop the run. */
async function cleanUpHome(
  pass: CopiesCleanupPass,
  accountHome: string,
  listing: HomeListing
): Promise<boolean> {
  const { args, settle } = pass
  // The account's lock folder is linked to the store's once its history moved: one folder.
  const folders = await settle(
    distinctFolders([join(args.storeHome, WRITER_LOCKS), join(accountHome, WRITER_LOCKS)])
  )
  if (!folders) {
    return false
  }
  if (!(await cleanUpListed(pass, accountHome, listing, folders.value))) {
    return false
  }
  await pass.pause(GAP_BETWEEN_HOMES_MS)
  return true
}

/** Deletes leftover copies ~/.codex holds; null when open files can't be told or it stopped. */
export async function cleanUpCodexAccountCopies(
  args: CleanUpCopiesArgs
): Promise<(CopiesTally & { homes: number; maxHoldMs: number }) | null> {
  const platform = args.platform ?? process.platform
  if (!canFindOpenFiles(platform)) {
    return null
  }
  const pass = createCopiesCleanupPass(args, platform)
  const random = args.random ?? Math.random
  const start = Math.floor(random() * args.homes.length)
  const homes = [...args.homes.slice(start), ...args.homes.slice(0, start)]
  // About one launch in four spends its budget on one pair larger than it, in the first home
  // that remembers one.
  let oversizedTurn = random() < OVERSIZED_TURN_ODDS

  for (const accountHome of homes) {
    if (args.shouldStop()) {
      return null
    }
    if (!pass.isMoved(accountHome)) {
      continue
    }
    if (pass.bytesLeft === 0 || Date.now() > pass.deadline) {
      // Later homes wait for a later launch.
      break
    }
    // Both the copies' and the originals' volumes: a remote writer is invisible to the open
    // checks, and coarse timestamps can hide a same-size rewrite from the keys.
    // On the worker: its probes (PowerShell on Windows) never start on main.
    const checked = await volumeVerdict(args.worker, [args.storeHome, accountHome], pass.settle)
    if (!checked || args.shouldStop()) {
      return null
    }
    if (!isUsableVolume(pass, checked.verdict)) {
      continue
    }
    const listAnswer = await pass.settle(
      args.worker.call({
        op: 'list',
        accountHome,
        storeHome: args.storeHome,
        managedAccountsRoot: args.managedAccountsRoot,
        maxBytes: pass.bytesLeft,
        launchBytes: MAX_BYTES_PER_LAUNCH,
        oversizedTurn,
        deadline: pass.deadline
      }),
      pass.deadline
    )
    if (!listAnswer || args.shouldStop()) {
      return null
    }
    const listed = readListing(pass, listAnswer.value)
    if (!listed) {
      continue
    }
    oversizedTurn &&= !listed.candidates.some((copy) => 2 * copy.size > MAX_BYTES_PER_LAUNCH)
    if (!(await cleanUpHome(pass, accountHome, listed))) {
      return null
    }
  }
  return pass.total
}
