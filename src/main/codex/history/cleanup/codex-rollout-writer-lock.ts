import { lstat, readdir, realpath, stat } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import {
  holdsAnyThreadLock,
  sweepStaleThreadLocks,
  WRITER_LOCKS
} from '../shared-store/codex-thread-writer-locks'
import { linksIntoWsl } from './codex-rollout-path-probes'

const UUID_PATTERN = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g

/** A reverted thread's name carries its thread id and its rollout id: either can be the lock's. */
export function extractCodexLockThreadIds(stem: string): string[] {
  return basename(stem).toLowerCase().match(UUID_PATTERN) ?? []
}

/**
 * Clears stale (unlocked) writer-lock files for candidate stems in one batched probe per lock
 * directory so per-rollout checks hit the fast ENOENT path without spawning per stale lock.
 */
export async function sweepStaleCodexWriterLocks(
  homes: readonly string[],
  stems: readonly string[]
): Promise<void> {
  const candidateIds = new Set<string>()
  for (const stem of stems) {
    for (const id of extractCodexLockThreadIds(stem)) {
      candidateIds.add(id)
    }
  }
  if (candidateIds.size === 0) {
    return
  }
  const seenDirs = new Set<string>()
  for (const home of homes) {
    const locks = join(home, WRITER_LOCKS)
    if (await linksIntoWsl(locks)) {
      continue
    }
    const resolved = await realpath(locks).catch(() => null)
    if (!resolved || seenDirs.has(resolved)) {
      continue
    }
    seenDirs.add(resolved)
    const names = await readdir(resolved).catch(() => null)
    if (!names) {
      continue
    }
    const matching: string[] = []
    for (const name of names) {
      const lower = name.toLowerCase()
      if (!lower.endsWith('.lock')) {
        continue
      }
      const id = lower.slice(0, -5)
      if (!candidateIds.has(id)) {
        continue
      }
      const entry = await lstat(join(resolved, name)).catch(() => null)
      if (entry?.isFile()) {
        matching.push(id)
      }
    }
    if (matching.length > 0) {
      await sweepStaleThreadLocks(resolved, matching)
    }
  }
}

/**
 * Codex holds an OS advisory lock on `thread-writer-locks/<thread id>.lock` while a process has
 * the thread open, also after a resume that hasn't written a turn yet. Stale unlocked `.lock`
 * files left behind on drop are probed via flock/LockFileEx instead of trusting file existence.
 * Homes that keep no lock directory give no such proof, so their rollouts are kept.
 */
export async function isOpenInCodex(homes: readonly string[], stem: string): Promise<boolean> {
  const ids = extractCodexLockThreadIds(stem)
  if (ids.length === 0) {
    return true
  }
  let keepsLocks = false
  const seenDirs = new Set<string>()
  for (const home of homes) {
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
    if (presentIds.length > 0 && (await holdsAnyThreadLock(resolved, presentIds))) {
      return true
    }
  }
  return !keepsLocks
}
