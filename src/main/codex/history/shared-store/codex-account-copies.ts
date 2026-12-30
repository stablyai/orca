import { basename, dirname, join } from 'node:path'
import { COMPRESSED_ROLLOUT_SUFFIX } from '../rollouts/codex-rollout-compressed-twin'
import {
  copyRootFor,
  findOriginal,
  walkCopies,
  type CopyRoot,
  type WalkStop
} from './codex-account-copy-roots'
import {
  keptKey,
  readKeptCopies,
  writeKeptCopies,
  writeOversizedCopies,
  type KeptCopies,
  type KeptRecord
} from './codex-account-copies-kept'
import { noteHomeWalk, skipQuietHome } from './codex-account-copies-quiet'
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
// Eight batches: what a launch moves, compares and deletes for one home in its time.
const MAX_CANDIDATES = 1_024
// The most one oversized turn reads (both files together); anything larger is kept.
const OVERSIZED_MAX_BYTES = 16 * 1024 ** 3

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

type Examined =
  | { candidate: CopyCandidate }
  | { kept: keyof CopiesTally; differsKey?: string }
  | { skip: true }

/** The cheap checks for one copy, no bytes read: a candidate, or why it stays. */
function examine(
  accountHome: string,
  root: CopyRoot,
  copy: string,
  kept: KeptRecord,
  inside: { home: (path: string) => boolean; store: (path: string) => boolean }
): Examined {
  const stats = lstatOrNull(copy)
  if (!stats?.isFile()) {
    return { skip: true }
  }
  if (!inside.home(copy)) {
    return { kept: 'error' }
  }
  const original = findOriginal(root, copy)
  if (original === 'error') {
    return { kept: 'error' }
  }
  if (!original) {
    return { kept: 'missing_original' }
  }
  // An original behind a link or on another volume isn't covered by ~/.codex's volume check.
  if (!inside.store(original.path)) {
    return { kept: 'stuckVolumeType' }
  }
  // Another name for the copy's bytes could be a live writer's.
  if (stats.nlink > 1n || original.stats.ino === stats.ino) {
    return { kept: 'linked' }
  }
  // Another user could write it, and no open check sees their processes.
  if (!onlyOwnerWrites(stats)) {
    return { kept: 'open' }
  }
  // One form compressed and the other not: kept. Decoding can't prove a `.zst` complete
  // (a cut-off frame or checksum still decodes), so content is only compared as stored.
  const compressed = copy.endsWith(COMPRESSED_ROLLOUT_SUFFIX)
  if (compressed !== original.path.endsWith(COMPRESSED_ROLLOUT_SUFFIX)) {
    return { kept: 'compressed' }
  }
  const key = keptKey(fileKey(stats), original.path, fileKey(original.stats))
  if (kept.differs[homePath(accountHome, copy)] === key) {
    return { kept: 'differs', differsKey: key }
  }
  if (compressed ? stats.size !== original.stats.size : stats.size > original.stats.size) {
    return { kept: 'differs' }
  }
  return {
    candidate: { copy, original: original.path, copyKey: fileKey(stats), size: Number(stats.size) }
  }
}

/** An oversized turn: one remembered copy larger than the whole budget, alone, if still one. */
function oversizedCandidate(
  args: { accountHome: string; storeHome: string; launchBytes: number },
  kept: KeptRecord,
  inside: { home: (path: string) => boolean; store: (path: string) => boolean }
): { name: string; candidate: CopyCandidate | null } | null {
  const name = kept.oversized[Math.floor(Math.random() * kept.oversized.length)]
  if (name === undefined) {
    return null
  }
  const root = copyRootFor(args.accountHome, args.storeHome, name)
  const found = root
    ? examine(args.accountHome, root, join(args.accountHome, ...name.split('/')), kept, inside)
    : null
  return {
    name,
    candidate:
      found &&
      'candidate' in found &&
      2 * found.candidate.size > args.launchBytes &&
      2 * found.candidate.size <= OVERSIZED_MAX_BYTES
        ? found.candidate
        : null
  }
}

/**
 * Puts back anything an earlier launch left in the trash, then lists rollout copies whose ~/.codex
 * original is in the same form and at least as long, whole files only, until the pairs fill
 * `maxBytes` (both files counted), within a third of the time left. Reads no file's bytes.
 */
export function listCodexAccountCopies(args: {
  accountHome: string
  storeHome: string
  managedAccountsRoot: string
  maxBytes: number
  deadline: number
  /** The whole launch's budget: a pair larger than it never fits in a normal turn. */
  launchBytes: number
  /** This launch spends its budget on one such pair, alone, when one is remembered. */
  oversizedTurn: boolean
}): { candidates: CopyCandidate[]; tally: CopiesTally } {
  assertOwnedHome(args)
  const tally = emptyTally()
  putBackLeftovers(args.accountHome, tally)
  // Before any notes are read. A quiet home remembers no oversized copy (finding one isn't quiet).
  if (skipQuietHome(args.accountHome)) {
    return { candidates: [], tally }
  }
  const kept = readKeptCopies(args.accountHome)
  const inside = {
    home: insideHomeCheck(args.accountHome),
    store: insideHomeCheck(args.storeHome)
  }
  if (args.oversizedTurn) {
    const big = oversizedCandidate(args, kept, inside)
    if (big?.candidate) {
      return { candidates: [big.candidate], tally }
    }
    // Gone or changed: forgotten, and this launch takes a normal turn instead.
    if (big) {
      kept.oversized = kept.oversized.filter((name) => name !== big.name)
      writeOversizedCopies(args.accountHome, kept.oversized)
    }
  }
  const candidates: CopyCandidate[] = []
  const stillKept: KeptCopies = {}
  const oversized = new Set<string>()
  const stop: WalkStop = { failed: 0, cut: false }
  // The rest of the launch's time is for moving, comparing and deleting.
  const walkBy = Date.now() + Math.max(0, args.deadline - Date.now()) / 3
  let reserved = 0
  // Copies left only for this launch's remaining budget: a later launch can still take them.
  let waitingForBudget = 0
  for (const { root, copy } of walkCopies(args.accountHome, args.storeHome, walkBy, stop)) {
    if (Date.now() > walkBy) {
      stop.cut = true
      tally.deferred += 1
      break
    }
    let found: Examined
    try {
      found = examine(args.accountHome, root, copy, kept, inside)
    } catch {
      found = { kept: 'error' }
    }
    if ('skip' in found) {
      continue
    }
    if ('kept' in found) {
      tally[found.kept] += 1
      if (found.differsKey) {
        stillKept[homePath(args.accountHome, copy)] = found.differsKey
      }
      continue
    }
    const { candidate } = found
    // Past the ceiling a pair is never read at all: it stays, whatever its bytes.
    if (2 * candidate.size > OVERSIZED_MAX_BYTES) {
      tally.deferred += 1
      continue
    }
    if (2 * candidate.size > args.launchBytes) {
      // Remembered for an oversized turn, which then needn't walk the home to find it.
      oversized.add(homePath(args.accountHome, copy))
      tally.deferred += 1
      continue
    }
    if (reserved + 2 * candidate.size > args.maxBytes) {
      waitingForBudget += 1
      tally.deferred += 1
      continue
    }
    reserved += 2 * candidate.size
    candidates.push(candidate)
    // The budget (or the count main handles per launch) is spent: the rest waits, unvisited.
    if (reserved >= args.maxBytes - FULL_SLACK_BYTES || candidates.length >= MAX_CANDIDATES) {
      stop.cut = true
      break
    }
  }
  tally.error += stop.failed
  // A walk that didn't reach every copy keeps the notes it didn't look at.
  const partial = stop.cut || stop.failed > 0
  const found = candidates.length + oversized.size + waitingForBudget
  noteHomeWalk(args.accountHome, { complete: !partial, found })
  const next: KeptRecord = {
    differs: partial ? { ...kept.differs, ...stillKept } : stillKept,
    oversized: [...(partial ? new Set([...kept.oversized, ...oversized]) : oversized)].sort()
  }
  if (Object.keys(next.differs).length !== Object.keys(kept.differs).length) {
    writeKeptCopies(args.accountHome, next)
  }
  if (next.oversized.join('\n') !== [...kept.oversized].sort().join('\n')) {
    writeOversizedCopies(args.accountHome, next.oversized)
  }
  return { candidates, tally }
}
