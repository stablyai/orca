import { getRuntimePathBasename } from '#shared/file-access/cross-platform-path'
import { parseWorktreePreparationIdOwnerPid } from '#shared/worktree/creation/create-preparation'
import { areWorktreePathsEqual } from '../../git/worktrees/catalog/worktree-path-comparison'
import {
  invalidatedSinceWorktreeChange,
  nextWorktreeChangeSeq,
  runWorktreeChangeInvalidators
} from './worktree-change-invalidators'
import { WORKTREE_BASE_POLL_INTERVAL_MS } from './worktree-base-poll-interval'

// The base marker poller reports a new checkout up to one poll (plus its debounce) after the write.
const ORCA_WORKTREE_MUTATION_SETTLE_MS = WORKTREE_BASE_POLL_INTERVAL_MS + 1_000

// One continuous hold (overlapping or back-to-back writes plus their settle) never outlasts this,
// so a burst of creates cannot keep external changes from the renderer.
const ORCA_WORKTREE_MUTATION_MAX_HOLD_MS = 10_000 + ORCA_WORKTREE_MUTATION_SETTLE_MS

// Large-repo creates and removals (git worktree add/remove, branch delete, and cleanup) outlast
// the short burst cap; bound the hold so external structural changes cannot stay muted indefinitely.
export const WORKTREE_CREATE_MUTATION_MAX_HOLD_MS = 60_000 + ORCA_WORKTREE_MUTATION_SETTLE_MS
export const WORKTREE_REMOVE_MUTATION_MAX_HOLD_MS = 60_000 + ORCA_WORKTREE_MUTATION_SETTLE_MS

export type WatchedWorktreeStructureAttribution =
  | { kind: 'worktree-path'; path: string; isDelete?: boolean }
  | { kind: 'git-admin-entry'; entryName: string; isDelete?: boolean; mutableState?: boolean }
  | { kind: 'external' }

type WorktreeMutationTarget = {
  worktreePaths: string[]
  adminBaseNames: string[]
}

type WorktreeMutationHold = {
  id: number
  originSince: number
  since: number
  settleUntil: number
  maxHoldMs: number
  hardMaxMs: number
  unscopedActive: number
  unscopedSettleUntil: number
  hadUnscoped: boolean
  settledAtSeq: number | null
  announcedAtSeq: number | null
  targets: WorktreeMutationTarget[]
}

type SettledCreateHold = {
  id: number
  settledAtSeq: number | null
  announcedAtSeq: number | null
}

let nextHoldId = 0
const activeMutations = new Map<string, number>()
// `settleUntil` is 0 while a write runs; the hold ends for good once nothing is active or settling.
const holds = new Map<string, WorktreeMutationHold>()
// Retained across hold expiry so out-of-phase watches (git-common + base) read the same release outcome.
const settledCreateHolds = new Map<string, SettledCreateHold>()
// Lowercased basenames of preparations finalized into live checkouts (never treated as hidden rearm).
const finalizedPreparationNames = new Set<string>()

const GIT_ADMIN_COLLISION_SUFFIX = /^[1-9]\d*$/

function buildMutationTarget(
  targetPaths: readonly string[] | undefined
): WorktreeMutationTarget | null {
  if (!targetPaths || targetPaths.length === 0) {
    return null
  }
  const worktreePaths = [...new Set(targetPaths.filter((path) => path.length > 0))]
  if (worktreePaths.length === 0) {
    return null
  }
  const adminBaseNames = [
    ...new Set(
      worktreePaths
        .map((path) => getRuntimePathBasename(path))
        .filter((baseName) => baseName.length > 0)
    )
  ]
  return { worktreePaths, adminBaseNames }
}

function normalizeAdminEntryName(name: string, platform: NodeJS.Platform): string {
  if (platform === 'win32') {
    return name.toLowerCase()
  }
  return platform === 'darwin' ? name.normalize('NFC') : name
}

function matchesCreateTargetPath(
  leftPath: string,
  rightPath: string,
  platform: NodeJS.Platform
): boolean {
  return (
    areWorktreePathsEqual(leftPath, rightPath, platform) ||
    (platform === 'darwin' &&
      areWorktreePathsEqual(leftPath.normalize('NFC'), rightPath.normalize('NFC'), platform))
  )
}

function matchesAdminEntryBaseName(
  entryName: string,
  baseName: string,
  platform: NodeJS.Platform,
  allowCollisionSuffix: boolean
): boolean {
  const normalizedBase = normalizeAdminEntryName(baseName, platform)
  if (!normalizedBase) {
    return false
  }
  const normalizedEntry = normalizeAdminEntryName(entryName, platform)
  if (normalizedEntry === normalizedBase) {
    return true
  }
  if (!allowCollisionSuffix) {
    return false
  }
  // Git resolves admin-dir collisions with positive decimal suffixes; sanitized `.lock`/`..` names safely bypass.
  return (
    normalizedEntry.startsWith(normalizedBase) &&
    GIT_ADMIN_COLLISION_SUFFIX.test(normalizedEntry.slice(normalizedBase.length))
  )
}

function isHoldWithinCap(hold: WorktreeMutationHold, now: number): boolean {
  return now - hold.since < hold.maxHoldMs && now - hold.originSince < hold.hardMaxMs
}

function liveHold(repoId: string, now: number): WorktreeMutationHold | null {
  const hold = holds.get(repoId)
  if (hold && !activeMutations.has(repoId) && now >= hold.settleUntil) {
    holds.delete(repoId)
    return null
  }
  return hold ?? null
}

/**
 * Runs an Orca worktree write, then the single invalidation it owes. The repo's structural watcher
 * notices are held through the write and its echoes, then flushed together.
 */
export async function runOrcaWorktreeMutation<T>(
  repoId: string,
  mutate: () => Promise<T>,
  options?: { maxHoldMs?: number; targetPaths?: readonly string[] }
): Promise<T> {
  const now = Date.now()
  const requestedMaxHoldMs = options?.maxHoldMs ?? ORCA_WORKTREE_MUTATION_MAX_HOLD_MS
  const target = buildMutationTarget(options?.targetPaths)
  const existing = liveHold(repoId, now)
  const hold = existing ?? {
    id: ++nextHoldId,
    originSince: now,
    since: now,
    settleUntil: 0,
    maxHoldMs: requestedMaxHoldMs,
    hardMaxMs: requestedMaxHoldMs,
    unscopedActive: 0,
    unscopedSettleUntil: 0,
    hadUnscoped: false,
    settledAtSeq: null,
    announcedAtSeq: null,
    targets: []
  }
  hold.settleUntil = 0
  hold.settledAtSeq = null
  hold.announcedAtSeq = null
  settledCreateHolds.delete(repoId)
  // Keep an already-expired hold released until the repo settles instead of re-arming it with a larger cap.
  if (!existing || isHoldWithinCap(existing, now)) {
    hold.maxHoldMs = Math.max(hold.maxHoldMs, requestedMaxHoldMs)
    hold.hardMaxMs = Math.max(hold.hardMaxMs, requestedMaxHoldMs)
  }
  if (target) {
    hold.targets.push(target)
  } else {
    hold.unscopedActive += 1
    hold.unscopedSettleUntil = 0
    hold.hadUnscoped = true
  }
  holds.set(repoId, hold)
  activeMutations.set(repoId, (activeMutations.get(repoId) ?? 0) + 1)
  try {
    return await mutate()
  } finally {
    const beforeInvalidateSeq = nextWorktreeChangeSeq()
    // A failed write may still have left admin state behind; invalidate either way.
    runWorktreeChangeInvalidators(repoId)
    const finishedAt = Date.now()
    if (!target) {
      hold.unscopedActive = Math.max(0, hold.unscopedActive - 1)
      if (hold.unscopedActive === 0) {
        hold.unscopedSettleUntil = finishedAt + ORCA_WORKTREE_MUTATION_SETTLE_MS
      }
    }
    const remaining = (activeMutations.get(repoId) ?? 1) - 1
    if (remaining > 0) {
      activeMutations.set(repoId, remaining)
    } else {
      activeMutations.delete(repoId)
      // Reset extended caps once active work finishes so follow-up default-cap writes keep the short cap,
      // while `originSince + hardMaxMs` bounds back-to-back extended writes.
      if (hold.maxHoldMs > ORCA_WORKTREE_MUTATION_MAX_HOLD_MS) {
        if (isHoldWithinCap(hold, finishedAt)) {
          hold.since = finishedAt
        }
        hold.maxHoldMs = ORCA_WORKTREE_MUTATION_MAX_HOLD_MS
      }
      hold.settleUntil = finishedAt + ORCA_WORKTREE_MUTATION_SETTLE_MS
      hold.settledAtSeq = beforeInvalidateSeq
      if (!hold.hadUnscoped && hold.targets.length > 0) {
        settledCreateHolds.set(repoId, {
          id: hold.id,
          settledAtSeq: hold.settledAtSeq,
          announcedAtSeq: hold.announcedAtSeq
        })
      }
    }
  }
}

/** Marks a consumed preparation as a live checkout while keeping it matched on the active create hold. */
export function recordOrcaWorktreeFinalizedPreparation(repoId: string, preparedPath: string): void {
  const baseName = getRuntimePathBasename(preparedPath)
  if (!baseName) {
    return
  }
  finalizedPreparationNames.add(baseName.toLowerCase())
  const hold = liveHold(repoId, Date.now())
  if (hold) {
    hold.targets.push({ worktreePaths: [], adminBaseNames: [baseName] })
  }
}

function matchesCreateTarget(
  hold: WorktreeMutationHold,
  attribution: Exclude<WatchedWorktreeStructureAttribution, { kind: 'external' }>,
  platform: NodeJS.Platform,
  allowAdminSuffix: boolean
): boolean {
  if (attribution.kind === 'worktree-path') {
    if (attribution.isDelete) {
      return false
    }
    return hold.targets.some((target) =>
      target.worktreePaths.some((targetPath) =>
        matchesCreateTargetPath(attribution.path, targetPath, platform)
      )
    )
  }
  if (
    parseWorktreePreparationIdOwnerPid(attribution.entryName) === process.pid &&
    !finalizedPreparationNames.has(attribution.entryName.toLowerCase())
  ) {
    return true
  }
  if (attribution.isDelete) {
    return false
  }
  if (attribution.mutableState && hold.announcedAtSeq !== null) {
    // Standard desktop runs a spawn-free head patch; headMovesNeedListing takes at most 1 listing on a late own HEAD echo.
    return false
  }
  return hold.targets.some((target) =>
    target.adminBaseNames.some((baseName) =>
      matchesAdminEntryBaseName(attribution.entryName, baseName, platform, allowAdminSuffix)
    )
  )
}

function findOwnCreateEchoHoldId(
  repoId: string,
  attribution: WatchedWorktreeStructureAttribution,
  now: number,
  platform: NodeJS.Platform,
  allowAdminSuffix: boolean
): number | null {
  if (attribution.kind === 'external') {
    return null
  }
  const hold = liveHold(repoId, now)
  if (!hold || !isHoldWithinCap(hold, now) || hold.targets.length === 0) {
    return null
  }
  return matchesCreateTarget(hold, attribution, platform, allowAdminSuffix) ? hold.id : null
}

/** Hold id when a concrete structural watcher event matches an active/settling target-scoped Orca create. */
export function matchOwnCreateEchoHoldId(
  repoId: string,
  attribution: WatchedWorktreeStructureAttribution,
  now = Date.now(),
  platform: NodeJS.Platform = process.platform
): number | null {
  return findOwnCreateEchoHoldId(repoId, attribution, now, platform, false)
}

/** True when a concrete structural watcher event does not match any active/settling Orca create target. */
export function isWatchedWorktreeStructureExternalToCreate(
  repoId: string,
  attribution: WatchedWorktreeStructureAttribution,
  now = Date.now(),
  platform: NodeJS.Platform = process.platform
): boolean {
  return findOwnCreateEchoHoldId(repoId, attribution, now, platform, true) === null
}

/** How a watch should flush notices that matched only own create echoes of `holdId`. */
export function getOwnCreateEchoReleaseAction(
  repoId: string,
  holdId: number
): 'suppress' | 'settled' | 'changed' {
  const live = holds.get(repoId)
  if (live?.id === holdId && live.hadUnscoped) {
    return 'changed'
  }
  const record = live?.id === holdId ? live : settledCreateHolds.get(repoId)
  if (!record || record.id !== holdId) {
    return 'changed'
  }
  if (
    record.announcedAtSeq !== null &&
    invalidatedSinceWorktreeChange(repoId, record.announcedAtSeq)
  ) {
    return 'suppress'
  }
  if (record.settledAtSeq !== null && invalidatedSinceWorktreeChange(repoId, record.settledAtSeq)) {
    return 'settled'
  }
  return 'changed'
}

/** Listing now would be overtaken by the write's trailing invalidation or by its own late echoes. */
export function holdsWatchedWorktreeStructure(
  repoId: string,
  now = Date.now(),
  options?: { hasExternalStructure?: boolean }
): boolean {
  const hold = liveHold(repoId, now)
  // Past the cap, notices flow until the repo fully settles and a later write starts a new hold.
  if (!hold || !isHoldWithinCap(hold, now)) {
    return false
  }
  if (hold.unscopedActive > 0 || now < hold.unscopedSettleUntil) {
    return true
  }
  return options?.hasExternalStructure !== true
}

/** A create's notice keeps its repo settling a while longer, so the rearm it fires next joins one release. */
export function extendOrcaWorktreeSettle(repoId: string, now = Date.now()): void {
  const hold = liveHold(repoId, now)
  // Only a settling hold stretches; the cap from `since` still bounds it.
  if (hold && hold.settleUntil > 0) {
    const nextSettleUntil = Math.max(hold.settleUntil, now + ORCA_WORKTREE_MUTATION_SETTLE_MS)
    hold.settleUntil = nextSettleUntil
    if (hold.unscopedActive === 0 && hold.unscopedSettleUntil > now) {
      hold.unscopedSettleUntil = Math.max(hold.unscopedSettleUntil, nextSettleUntil)
    }
    if (!hold.hadUnscoped && hold.targets.length > 0 && isHoldWithinCap(hold, now)) {
      hold.announcedAtSeq = nextWorktreeChangeSeq()
      settledCreateHolds.set(repoId, {
        id: hold.id,
        settledAtSeq: hold.settledAtSeq,
        announcedAtSeq: hold.announcedAtSeq
      })
    }
  }
}
