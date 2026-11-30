import { basename, dirname } from 'node:path'
import { COMPRESSED_ROLLOUT_SUFFIX } from '../rollouts/codex-rollout-compressed-twin'
import { findOriginal, walkCopies, type WalkStop } from './codex-account-copy-roots'
import {
  keptKey,
  readKeptCopies,
  writeKeptCopies,
  type KeptCopies
} from './codex-account-copies-kept'
import { emptyTally, type CopiesTally } from './codex-account-copies-tally'
import { homePath, putBackLeftovers } from './codex-account-copies-trash'
import {
  fileKey,
  insideHomeCheck,
  lstatOrNull,
  onlyOwnerWrites,
  type CopyCandidate
} from './codex-account-copy-checks'
import { assertOwnedHostCodexManagedHomePath } from '../../../codex-accounts/managed-homes/host-codex-managed-home-ownership'

// Sync file calls on purpose: this runs on its own worker thread (see the worker entry).

// Within this much of the budget, the walk stops: no more small copies are worth the listing.
const FULL_SLACK_BYTES = 4 * 1024 ** 2

// Throws unless this is Orca's own account home (its marker names its account).
function assertOwnedHome(args: {
  accountHome: string
  storeHome: string
  managedAccountsRoot: string
}): void {
  assertOwnedHostCodexManagedHomePath({
    candidatePath: args.accountHome,
    managedAccountsRoot: args.managedAccountsRoot,
    systemCodexHomePath: args.storeHome,
    expectedAccountId: basename(dirname(args.accountHome))
  })
}

/**
 * Puts back anything an earlier launch left in the trash, then lists rollout copies whose ~/.codex
 * original is in the same form and at least as long, whole files only, until the pairs fill
 * `maxBytes` (both files counted). Reads no file's bytes.
 */
export function listCodexAccountCopies(args: {
  accountHome: string
  storeHome: string
  managedAccountsRoot: string
  maxBytes: number
  deadline: number
  /** The whole launch's budget: a pair larger than it never fits in a normal turn. */
  launchBytes: number
  /** This launch spends its budget on one such pair, alone. */
  oversizedTurn: boolean
}): { candidates: CopyCandidate[]; tally: CopiesTally } {
  assertOwnedHome(args)
  const tally = emptyTally()
  putBackLeftovers(args.accountHome, tally)
  const candidates: CopyCandidate[] = []
  let oversized = 0
  let bigOne: CopyCandidate | null = null
  const kept = readKeptCopies(args.accountHome)
  const stillKept: KeptCopies = {}
  const stop: WalkStop = { failed: 0, cut: false }
  let reserved = 0
  const insideHome = insideHomeCheck(args.accountHome)
  for (const { root, copy } of walkCopies(args.accountHome, args.storeHome, args.deadline, stop)) {
    if (Date.now() > args.deadline) {
      stop.cut = true
      tally.deferred += 1
      break
    }
    try {
      const stats = lstatOrNull(copy)
      if (!stats?.isFile()) {
        continue
      }
      if (!insideHome(copy)) {
        tally.error += 1
        continue
      }
      const original = findOriginal(root, copy)
      if (original === 'error') {
        tally.error += 1
        continue
      }
      if (!original) {
        tally.missing_original += 1
        continue
      }
      // Another name for the copy's bytes could be a live writer's.
      if (stats.nlink > 1n || original.stats.ino === stats.ino) {
        tally.linked += 1
        continue
      }
      // Another user could write it, and no open check sees their processes.
      if (!onlyOwnerWrites(stats)) {
        tally.open += 1
        continue
      }
      // One form compressed and the other not: kept. Decoding can't prove a `.zst` complete
      // (a cut-off frame or checksum still decodes), so content is only compared as stored.
      if (
        copy.endsWith(COMPRESSED_ROLLOUT_SUFFIX) !==
        original.path.endsWith(COMPRESSED_ROLLOUT_SUFFIX)
      ) {
        tally.compressed += 1
        continue
      }
      const name = homePath(args.accountHome, copy)
      const key = keptKey(fileKey(stats), original.path, fileKey(original.stats))
      if (kept[name] === key) {
        stillKept[name] = key
        tally.differs += 1
        continue
      }
      if (
        copy.endsWith(COMPRESSED_ROLLOUT_SUFFIX)
          ? stats.size !== original.stats.size
          : stats.size > original.stats.size
      ) {
        tally.differs += 1
        continue
      }
      const size = Number(stats.size)
      const candidate = { copy, original: original.path, copyKey: fileKey(stats), size }
      if (2 * size > args.launchBytes) {
        // Larger than the whole budget: one such pair, picked at random, gets its own turn.
        oversized += 1
        if (args.oversizedTurn && Math.random() * oversized < 1) {
          bigOne = candidate
        }
        tally.deferred += 1
        continue
      }
      if (args.oversizedTurn) {
        continue
      }
      if (reserved + 2 * size > args.maxBytes) {
        tally.deferred += 1
        continue
      }
      reserved += 2 * size
      candidates.push(candidate)
      // The budget is spent: the rest waits, unvisited, for a later launch.
      if (reserved >= args.maxBytes - FULL_SLACK_BYTES) {
        stop.cut = true
        break
      }
    } catch {
      tally.error += 1
    }
  }
  if (bigOne) {
    tally.deferred -= 1
    candidates.push(bigOne)
  }
  tally.error += stop.failed
  // A walk that didn't reach every copy keeps the notes it didn't look at.
  const next = stop.cut || stop.failed > 0 ? { ...kept, ...stillKept } : stillKept
  if (Object.keys(next).length !== Object.keys(kept).length) {
    writeKeptCopies(args.accountHome, next)
  }
  return { candidates, tally }
}
