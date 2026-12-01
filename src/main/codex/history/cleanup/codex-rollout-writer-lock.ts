import { lstat, readdir, realpath, stat } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import {
  holdsAnyThreadLock,
  sweepStaleThreadLocks,
  WRITER_LOCKS,
  type ThreadLockProbeOutcome
} from '../shared-store/codex-thread-writer-locks'
import { linksIntoWsl } from './codex-rollout-path-probes'

const UUID_PATTERN = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g
const LOCK_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const SMALL_BATCH_LIMIT = 16
const PROBE_FAILURE_BACKOFF_MS = 30_000

/** Shared across a sweep so missing helpers or transient timeouts don't respawn per candidate. */
export type CodexWriterLockSweepState = {
  sweptDirs: Set<string>
  helperUnavailable: boolean
  backoffUntil: number
}

export function createCodexWriterLockSweepState(): CodexWriterLockSweepState {
  return { sweptDirs: new Set(), helperUnavailable: false, backoffUntil: 0 }
}

function shouldSkipLockProbe(state?: CodexWriterLockSweepState): boolean {
  return Boolean(state && (state.helperUnavailable || Date.now() < state.backoffUntil))
}

function recordLockProbeOutcome(
  state: CodexWriterLockSweepState | undefined,
  outcome: ThreadLockProbeOutcome | 'ok'
): void {
  if (!state) {
    return
  }
  if (outcome === 'unavailable') {
    state.helperUnavailable = true
  } else if (outcome === 'failed') {
    state.backoffUntil = Date.now() + PROBE_FAILURE_BACKOFF_MS
  }
}

/** A reverted thread's name carries its thread id and its rollout id: either can be the lock's. */
export function extractCodexLockThreadIds(stem: string): string[] {
  return basename(stem).toLowerCase().match(UUID_PATTERN) ?? []
}

async function listPresentLockIds(
  locksDir: string,
  candidateIds: ReadonlySet<string> | null,
  signal?: AbortSignal
): Promise<string[]> {
  if (candidateIds && candidateIds.size <= SMALL_BATCH_LIMIT) {
    const present: string[] = []
    for (const id of candidateIds) {
      signal?.throwIfAborted()
      const entry = await lstat(join(locksDir, `${id}.lock`)).catch(() => null)
      if (entry?.isFile()) {
        present.push(id)
      }
    }
    return present
  }
  signal?.throwIfAborted()
  const names = await readdir(locksDir).catch(() => null)
  if (!names) {
    return []
  }
  const matching: string[] = []
  for (const name of names) {
    signal?.throwIfAborted()
    const lower = name.toLowerCase()
    if (!lower.endsWith('.lock')) {
      continue
    }
    const id = lower.slice(0, -5)
    if (candidateIds ? !candidateIds.has(id) : !LOCK_ID_PATTERN.test(id)) {
      continue
    }
    const entry = await lstat(join(locksDir, name)).catch(() => null)
    if (entry?.isFile()) {
      matching.push(id)
    }
  }
  return matching
}

/**
 * Clears stale (unlocked) writer-lock files in one batched probe per lock directory so per-rollout
 * checks hit the fast ENOENT path without spawning per stale lock. When `sweptLockDirs` is shared
 * across batches of a sweep, each lock directory is swept at most once per sweep.
 */
export async function sweepStaleCodexWriterLocks(
  homes: readonly string[],
  stems: readonly string[],
  sweepState?: CodexWriterLockSweepState,
  signal?: AbortSignal,
  sweepAll = false
): Promise<void> {
  signal?.throwIfAborted()
  if (shouldSkipLockProbe(sweepState)) {
    return
  }
  const candidateIds = sweepAll ? null : new Set<string>()
  if (candidateIds) {
    for (const stem of stems) {
      for (const id of extractCodexLockThreadIds(stem)) {
        candidateIds.add(id)
      }
    }
    if (candidateIds.size === 0) {
      return
    }
  }
  const seenDirs = sweepState?.sweptDirs ?? new Set<string>()
  for (const home of homes) {
    signal?.throwIfAborted()
    if (shouldSkipLockProbe(sweepState)) {
      return
    }
    const locks = join(home, WRITER_LOCKS)
    if (await linksIntoWsl(locks)) {
      continue
    }
    const resolved = await realpath(locks).catch(() => null)
    if (!resolved || seenDirs.has(resolved)) {
      continue
    }
    seenDirs.add(resolved)
    const matching = await listPresentLockIds(resolved, candidateIds, signal)
    if (matching.length > 0) {
      const outcome = await sweepStaleThreadLocks(resolved, matching, signal)
      recordLockProbeOutcome(sweepState, outcome)
      if (outcome !== 'ok') {
        return
      }
    }
  }
}

/**
 * Codex holds an OS advisory lock on `thread-writer-locks/<thread id>.lock` while a process has
 * the thread open, also after a resume that hasn't written a turn yet. Stale unlocked `.lock`
 * files left behind on drop are probed via flock/LockFileEx instead of trusting file existence.
 * Homes that keep no lock directory give no such proof, so their rollouts are kept.
 */
export async function isOpenInCodex(
  homes: readonly string[],
  stem: string,
  signal?: AbortSignal,
  sweepState?: CodexWriterLockSweepState
): Promise<boolean> {
  signal?.throwIfAborted()
  const ids = extractCodexLockThreadIds(stem)
  if (ids.length === 0) {
    return true
  }
  let keepsLocks = false
  const seenDirs = new Set<string>()
  for (const home of homes) {
    signal?.throwIfAborted()
    const locks = join(home, WRITER_LOCKS)
    if (await linksIntoWsl(locks)) {
      return true
    }
    const dirStat = await stat(locks).then(
      (entry) => entry,
      (error: unknown) => (isDefinitiveAbsence(error) ? null : undefined)
    )
    if (dirStat === undefined) {
      return true
    }
    if (dirStat === null) {
      continue
    }
    if (!dirStat.isDirectory()) {
      return true
    }
    keepsLocks = true
    const resolved = await realpath(locks).catch(() => locks)
    if (seenDirs.has(resolved)) {
      continue
    }
    seenDirs.add(resolved)
    const presentIds: string[] = []
    for (const id of ids) {
      signal?.throwIfAborted()
      try {
        const entry = await lstat(join(resolved, `${id}.lock`))
        if (!entry.isFile()) {
          return true
        }
        presentIds.push(id)
      } catch (error) {
        if (!isDefinitiveAbsence(error)) {
          return true
        }
      }
    }
    if (presentIds.length > 0) {
      if (shouldSkipLockProbe(sweepState)) {
        return true
      }
      const outcome = await holdsAnyThreadLock(resolved, presentIds, signal)
      recordLockProbeOutcome(sweepState, outcome)
      if (outcome !== 'idle') {
        return true
      }
    }
  }
  return !keepsLocks
}
