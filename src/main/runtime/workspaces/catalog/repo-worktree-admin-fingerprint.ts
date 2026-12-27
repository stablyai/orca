import { createHash } from 'node:crypto'
import { readdir, readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { resolveGitCommonDirectory } from '../../../../shared/git/metadata/git-common-directory'
import { mapWithConcurrency } from '../../../../shared/concurrency/map-with-concurrency'
import { withTimeout } from '../../../../shared/concurrency/promise-timeout-fallback'
import {
  BACKGROUND_WORKTREE_FS_CONCURRENCY,
  withBackgroundWorktreeFsSlot
} from '../../../lib/worktree-background-fs-semaphore'
import type { Repo } from '../../../../shared/repository/repo-types'
import type {
  WorktreeAdminProbeResult,
  WorktreeCatalogObservation,
  WorktreeCatalogVerifier
} from '../../../workspaces/catalog/repo-worktree-catalog-observation'
import {
  staggeredReconcileCeilingMs,
  WORKTREE_SCAN_ADMIN_FINGERPRINT_TIMEOUT_MS,
  WORKTREE_SCAN_ADMIN_RECONCILE_INTERVAL_MS
} from './worktree-scan-admin-budget'
import {
  decodeTrimmedUtf8Buffer,
  joinLeafPath
} from '../../../git/refs/resolution/packed-refs-parser'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { normalizeRuntimePathForComparison } from '#shared/file-access/cross-platform-path'
import { distroKeptStopped } from '../../../git/worktrees/catalog/worktree-stopped-distro'

// NUL can appear in neither a path nor a Git ref, so field boundaries stay unambiguous.
const FIELD_SEPARATOR = '\u0000'
const MISSING = '-'
const NOT_CHECKED = '?'

// Bound per-repo filesystem probes through the shared background semaphore so large repos cannot saturate libuv.
const LINKED_WORKTREE_PROBE_CONCURRENCY = BACKGROUND_WORKTREE_FS_CONCURRENCY
// Above this threshold, per-worktree stat/readFile probing (5+ ops/worktree) costs more than Git itself and
// risks timing out into `null` anyway; rely on native watchers + adaptive TTL instead.
const MAX_ADMIN_FINGERPRINT_LINKED_WORKTREES = 512

/** Lets a probe re-read only new entries and `changedCheckouts`; an empty `byEntryName` reads them all. */
export type KnownLinkedWorktreeStamps = {
  readonly byEntryName: Map<string, string>
  changedCheckouts: Iterable<string>
}

const inFlightAdminFingerprintProbes = new Map<string, Promise<WorktreeAdminProbeResult>>()
const lastFingerprintUnknownWarnAt = new Map<string, number>()

// Allow one primary row in addition to the linked worktrees.
export function skipsOversizedAdminProbe(previous?: WorktreeCatalogObservation): boolean {
  return (
    previous?.adminFingerprint === null &&
    previous.outcome.kind === 'rows' &&
    previous.outcome.worktrees.length > MAX_ADMIN_FINGERPRINT_LINKED_WORKTREES + 1
  )
}

/** Local-admin verifier shared by desktop and runtime catalog readers of one repo. */
export function createLocalAdminFingerprintVerifier(
  repo: Pick<Repo, 'id' | 'path'>,
  previous?: WorktreeCatalogObservation,
  known?: KnownLinkedWorktreeStamps
): WorktreeCatalogVerifier {
  const skipProbe = skipsOversizedAdminProbe(previous)
  return {
    get ceilingMs(): number {
      return staggeredReconcileCeilingMs(repo.id)
    },
    probe(options) {
      if (skipProbe) {
        return Promise.resolve({ fingerprint: null })
      }
      return options?.fresh
        ? startFreshRepoWorktreeAdminFingerprintProbe(repo.id, repo.path, known)
        : startSharedRepoWorktreeAdminFingerprintProbe(repo.id, repo.path, known)
    },
    onUnknown: (reason) => warnWorktreeAdminFingerprintUnknownOnce(repo.id, reason)
  }
}

/** A probe whose reads all start after this call: an older in-flight probe is awaited, never joined.
 * One still wedged past its budget answers unknown instead of stacking a second probe on the mount. */
async function startFreshRepoWorktreeAdminFingerprintProbe(
  repoId: string,
  repoPath: string,
  known?: KnownLinkedWorktreeStamps
): Promise<WorktreeAdminProbeResult> {
  const probeKey = adminProbeKey(repoId, known)
  const stale = inFlightAdminFingerprintProbes.get(probeKey)
  if (stale) {
    await stale
    // Any other probe now in the map started after `stale` settled, hence after this call.
    if (inFlightAdminFingerprintProbes.get(probeKey) === stale) {
      return { fingerprint: null }
    }
  }
  return startSharedRepoWorktreeAdminFingerprintProbe(repoId, repoPath, known)
}

/** Kept apart, so a listing never joins a probe that reuses older stamps. */
function adminProbeKey(repoId: string, known?: KnownLinkedWorktreeStamps): string {
  return known ? `${repoId}${FIELD_SEPARATOR}known` : repoId
}

/** One outstanding probe per repo, joined by every reader: timeouts do not cancel readdir/stat, so
 * repeated probes could exhaust libuv on wedged mounts. Joiners share its budget instead of restarting it. */
function startSharedRepoWorktreeAdminFingerprintProbe(
  repoId: string,
  repoPath: string,
  known?: KnownLinkedWorktreeStamps
): Promise<WorktreeAdminProbeResult> {
  const probeKey = adminProbeKey(repoId, known)
  const pending = inFlightAdminFingerprintProbes.get(probeKey)
  if (pending) {
    return pending
  }
  const probe = readRepoWorktreeAdminFingerprint(repoPath, known)
    .then((fingerprint) => ({ fingerprint }))
    .finally(() => {
      inFlightAdminFingerprintProbes.delete(probeKey)
    })
  const bounded = withTimeout<WorktreeAdminProbeResult>(
    probe,
    WORKTREE_SCAN_ADMIN_FINGERPRINT_TIMEOUT_MS,
    'timeout'
  )
  inFlightAdminFingerprintProbes.set(probeKey, bounded)
  return bounded
}

// Why once per reconcile window: a wedged mount answers "unknown" on every poll.
function warnWorktreeAdminFingerprintUnknownOnce(repoId: string, reason: string): void {
  const now = Date.now()
  const last = lastFingerprintUnknownWarnAt.get(repoId)
  if (last !== undefined && now - last < WORKTREE_SCAN_ADMIN_RECONCILE_INTERVAL_MS) {
    return
  }
  lastFingerprintUnknownWarnAt.set(repoId, now)
  console.warn(
    '[worktree-scan] admin fingerprint unknown; reusing cached rows until the reconcile ceiling',
    {
      repoId,
      reason
    }
  )
}

/** Fingerprint local Git admin state without a subprocess; null requires a real scan.
 * Sparse patterns and opaque packed/reftable tips need periodic unconditional rescans beyond coarse file stamps. */
export async function readRepoWorktreeAdminFingerprint(
  repoPath: string,
  known?: KnownLinkedWorktreeStamps
): Promise<string | null> {
  try {
    const commonDir = await resolveGitCommonDirectory(repoPath)
    if (!commonDir) {
      return null
    }
    const adminDir = path.join(commonDir, 'worktrees')
    const names = await readLinkedWorktreeNames(adminDir)
    if (names.length > MAX_ADMIN_FINGERPRINT_LINKED_WORKTREES) {
      return null
    }
    const [mainHead, mainExists, packedRefs, reftable] = await Promise.all([
      readHeadStamp(commonDir, commonDir),
      readExistenceStamp(repoPath),
      // A tip whose loose ref file was packed away still moves these.
      readFileStamp(path.join(commonDir, 'packed-refs')),
      readFileStamp(path.join(commonDir, 'reftable'))
    ])
    const reusable = known ? unchangedLinkedStamps(known, adminDir) : undefined
    const linked = await mapWithConcurrency(
      names,
      LINKED_WORKTREE_PROBE_CONCURRENCY,
      async (name) =>
        reusable?.get(name) ??
        (await withBackgroundWorktreeFsSlot(
          () => readLinkedWorktreeStamp(commonDir, adminDir, name, reftable !== MISSING),
          { scopeKey: commonDir }
        ))
    )
    if (known) {
      known.byEntryName.clear()
      names.forEach((name, index) => known.byEntryName.set(name, linked[index]!))
    }
    const hash = createHash('sha256')
    hash.update(mainHead).update(FIELD_SEPARATOR)
    hash.update(mainExists).update(FIELD_SEPARATOR)
    hash.update(packedRefs).update(FIELD_SEPARATOR)
    hash.update(reftable).update(FIELD_SEPARATOR)
    hash.update(String(names.length))
    for (const stamp of linked) {
      hash.update(FIELD_SEPARATOR).update(stamp)
    }
    return hash.digest('base64')
  } catch {
    return null
  }
}

function unchangedLinkedStamps(
  known: KnownLinkedWorktreeStamps,
  adminDir: string
): Map<string, string> {
  const changed = new Set(Array.from(known.changedCheckouts, normalizeRuntimePathForComparison))
  const unchanged = new Map<string, string>()
  for (const [name, stamp] of known.byEntryName) {
    const gitdir = stamp.split(FIELD_SEPARATOR, 2)[1]!
    // Git may store `gitdir` relative to its own entry.
    const checkout = path.dirname(path.resolve(adminDir, name, gitdir))
    if (!changed.has(normalizeRuntimePathForComparison(checkout))) {
      unchanged.set(name, stamp)
    }
  }
  return unchanged
}

async function readLinkedWorktreeStamp(
  commonDir: string,
  adminDir: string,
  name: string,
  reftable: boolean
): Promise<string> {
  const entryDir = joinLeafPath(adminDir, name)
  // Run leaf probes sequentially inside one semaphore slot so each slot consumes at most 1 libuv thread.
  // `gitdir` holds "<worktree>/.git"; its contents follow `git worktree move` and `git worktree repair`.
  const gitdirTarget = await readTrimmedFile(joinLeafPath(entryDir, 'gitdir'))
  const head = await readHeadStamp(commonDir, entryDir)
  const locked = await readFileStamp(joinLeafPath(entryDir, 'locked'))
  // Deleting a worktree directory outside Orca flips its `prunable` row without touching the admin dir.
  const worktreeExists = gitdirTarget
    ? await readLinkedCheckoutStamp(path.dirname(gitdirTarget))
    : MISSING
  // Reftable keeps a linked HEAD in its own stack (HEAD file is a fixed stub); every update renames tables.
  const worktreeRefs = reftable
    ? await readTrimmedFile(path.join(entryDir, 'reftable', 'tables.list'))
    : null
  return `${name}${FIELD_SEPARATOR}${gitdirTarget ?? MISSING}${FIELD_SEPARATOR}${head}${FIELD_SEPARATOR}${locked}${FIELD_SEPARATOR}${worktreeExists}${FIELD_SEPARATOR}${worktreeRefs ?? MISSING}`
}

/** Include symbolic HEAD's referenced tip; commits can move that ref without changing HEAD itself. */
async function readHeadStamp(commonDir: string, headDir: string): Promise<string> {
  const head = await readTrimmedFile(joinLeafPath(headDir, 'HEAD'))
  if (!head) {
    return MISSING
  }
  const refName =
    head.startsWith('ref:') && !head.includes('\n') && !head.includes('\r')
      ? head.slice(4).trim()
      : ''
  if (!refName || !isSafeRefName(refName)) {
    // Detached HEAD already holds the object id, and an unrecognized HEAD is covered by its own text.
    return head
  }
  // Per-worktree refs (`refs/bisect`, `refs/worktree`, `refs/rewritten`) live beside a linked checkout;
  // shared refs (`refs/heads/*`, etc.) live in commonDir, so avoid a guaranteed ENOENT in headDir.
  const tip =
    headDir !== commonDir && isPerWorktreeRefName(refName)
      ? ((await readTrimmedFile(path.join(headDir, refName))) ??
        (await readTrimmedFile(path.join(commonDir, refName))))
      : await readTrimmedFile(path.join(commonDir, refName))
  return `${head}${FIELD_SEPARATOR}${tip ?? MISSING}`
}

function isPerWorktreeRefName(refName: string): boolean {
  const normalized = refName.includes('\\') ? refName.replaceAll('\\', '/') : refName
  return (
    normalized.startsWith('refs/bisect/') ||
    normalized.startsWith('refs/worktree/') ||
    normalized.startsWith('refs/rewritten/')
  )
}

/** Keep a hand-edited HEAD from steering the probe outside the repo's ref store. */
function isSafeRefName(refName: string): boolean {
  const len = refName.length
  if (len <= 5 || path.isAbsolute(refName)) {
    return false
  }
  if (
    !refName.startsWith('refs/') &&
    !(refName.startsWith('refs') && refName.charCodeAt(4) === 0x5c)
  ) {
    return false
  }
  let segStart = 5
  for (let i = 5; i <= len; i += 1) {
    const ch = i < len ? refName.charCodeAt(i) : 0x2f
    if (ch === 0x2f || ch === 0x5c) {
      const segLen = i - segStart
      if (
        segLen === 0 ||
        (segLen === 1 && refName.charCodeAt(segStart) === 0x2e) ||
        (segLen === 2 &&
          refName.charCodeAt(segStart) === 0x2e &&
          refName.charCodeAt(segStart + 1) === 0x2e)
      ) {
        return false
      }
      segStart = i + 1
    }
  }
  return true
}

async function readLinkedWorktreeNames(adminDir: string): Promise<string[]> {
  try {
    const entries = await readdir(adminDir, { withFileTypes: true })
    const names: string[] = []
    for (let i = 0; i < entries.length; i += 1) {
      if (entries[i].isDirectory()) {
        names.push(entries[i].name)
      }
    }
    return names.sort()
  } catch (err) {
    // A repo with no linked worktrees has no admin dir at all; anything else is a real read failure.
    if (isDefinitiveAbsence(err)) {
      return []
    }
    throw err
  }
}

async function readTrimmedFile(filePath: string): Promise<string | null> {
  try {
    const trimmed = decodeTrimmedUtf8Buffer(await readFile(filePath))
    return trimmed.length > 0 ? trimmed : null
  } catch (err) {
    if (isDefinitiveAbsence(err)) {
      return null
    }
    throw err
  }
}

async function readFileStamp(filePath: string): Promise<string> {
  try {
    const stats = await stat(filePath)
    return `${stats.mtimeMs}:${stats.size}`
  } catch (err) {
    if (isDefinitiveAbsence(err)) {
      return MISSING
    }
    throw err
  }
}

/** Looking into a stopped distro would boot it; the stamp changes once it runs, so a real scan follows. */
async function readLinkedCheckoutStamp(checkoutPath: string): Promise<string> {
  return (await distroKeptStopped(checkoutPath))
    ? NOT_CHECKED
    : await readExistenceStamp(checkoutPath)
}

async function readExistenceStamp(targetPath: string): Promise<string> {
  try {
    await stat(targetPath)
    return 'y'
  } catch (err) {
    if (isDefinitiveAbsence(err)) {
      return 'n'
    }
    throw err
  }
}
