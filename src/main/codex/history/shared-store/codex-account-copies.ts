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
 * Puts back anything an earlier launch left in the trash, then lists each rollout copy the home
 * kept whose ~/.codex original is in the same form and at least as long, whole files only, until
 * the pairs fill `maxBytes` (both files counted). Reads no file's bytes.
 */
export function listCodexAccountCopies(args: {
  accountHome: string
  storeHome: string
  managedAccountsRoot: string
  maxBytes: number
  deadline: number
}): { candidates: CopyCandidate[]; tally: CopiesTally } {
  assertOwnedHome(args)
  const tally = emptyTally()
  putBackLeftovers(args.accountHome, tally)
  const candidates: CopyCandidate[] = []
  const eligible: CopyCandidate[] = []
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
      eligible.push({
        copy,
        original: original.path,
        copyKey: fileKey(stats),
        size: Number(stats.size)
      })
    } catch {
      tally.error += 1
    }
  }
  // From a random place each launch, so copies that keep failing (open, busy) can't hold the
  // budget ahead of the rest. Whole files only: a pair larger than what's left waits.
  const start = Math.floor(Math.random() * eligible.length)
  for (const candidate of [...eligible.slice(start), ...eligible.slice(0, start)]) {
    if (reserved + 2 * candidate.size > args.maxBytes) {
      tally.deferred += 1
      continue
    }
    reserved += 2 * candidate.size
    candidates.push(candidate)
  }
  tally.error += stop.failed
  // A walk that didn't reach every copy keeps the notes it didn't look at.
  const next = stop.cut || stop.failed > 0 ? { ...kept, ...stillKept } : stillKept
  if (Object.keys(next).length !== Object.keys(kept).length) {
    writeKeptCopies(args.accountHome, next)
  }
  return { candidates, tally }
}
