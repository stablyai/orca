import { errorMessage } from '#shared/errors/error-message'
import { lstat, realpath, rm } from 'node:fs/promises'
import { isAbsolute, resolve, sep } from 'node:path'
import type {
  SpaceReclaimApplyResult,
  SpaceReclaimCandidate
} from '#shared/workspace-disk-space/space-reclaim-types'
import { spaceReclaimIdleDays } from '#shared/workspace-disk-space/space-reclaim-classify'
import { probeSpaceReclaimGit } from './space-reclaim-git-probe'
import { runSpaceReclaimGit } from './space-reclaim-safe-git'
import { takeSpaceReclaimPlan, type SpaceReclaimPlan } from './space-reclaim-plan'
import { holdsNestedCheckout, spaceReclaimPathKey } from './space-reclaim-strays'

const CHANGED: SpaceReclaimApplyResult = {
  ok: false,
  reason: 'not-found',
  message: 'This item changed since the scan. Scan again.'
}

function failed(error: unknown): SpaceReclaimApplyResult {
  return {
    ok: false,
    reason: 'failed',
    message: errorMessage(error)
  }
}

function isInside(key: string, rootKey: string): boolean {
  return key !== rootKey && key.startsWith(rootKey.endsWith(sep) ? rootKey : rootKey + sep)
}

/**
 * The real path to delete, or null: the target must not be a link, must still exist, and must
 * resolve under the root's real path, so no link anywhere above it can point the delete elsewhere.
 */
export async function resolveSpaceReclaimTarget(
  path: string,
  root: string
): Promise<string | null> {
  const info = await lstat(path).catch(() => null)
  if (!info || info.isSymbolicLink()) {
    return null
  }
  const [real, realRoot] = await Promise.all([
    realpath(path).catch(() => null),
    realpath(root).catch(() => null)
  ])
  if (!real || !realRoot || !isInside(spaceReclaimPathKey(real), spaceReclaimPathKey(realRoot))) {
    return null
  }
  return real
}

async function stillIdle(path: string, idleDays: number | null): Promise<boolean> {
  if (idleDays === null) {
    return true
  }
  const info = await lstat(path).catch(() => null)
  return info !== null && spaceReclaimIdleDays(info.mtimeMs, Date.now()) >= idleDays
}

/** Fresh proof at removal time: the scan's verdict may be minutes old. */
async function refuseIfWorkAtRisk(
  path: string,
  wholeRepo = false
): Promise<SpaceReclaimApplyResult | null> {
  const git = await probeSpaceReclaimGit(path, undefined, { wholeRepo })
  if (git.dirty === false && git.unpushedCommits === 0) {
    return null
  }
  return {
    ok: false,
    reason: 'has-work',
    message:
      git.dirty === null || git.unpushedCommits === null
        ? 'Git could not confirm this checkout is clean and pushed.'
        : git.dirty
          ? 'This checkout has uncommitted changes.'
          : 'This checkout has commits no remote has.'
  }
}

async function gitCommonDir(worktreePath: string): Promise<string> {
  const { stdout } = await runSpaceReclaimGit(['rev-parse', '--git-common-dir'], worktreePath)
  const dir = stdout.trim()
  return isAbsolute(dir) ? dir : resolve(worktreePath, dir)
}

/** Whether git still lists the path as a linked worktree of the repo at cwd. */
async function isListedWorktree(cwd: string, worktreePath: string): Promise<boolean> {
  const { stdout } = await runSpaceReclaimGit(['worktree', 'list', '--porcelain'], cwd)
  const want = spaceReclaimPathKey(worktreePath)
  return stdout
    .split('\n')
    .some((line) => line.startsWith('worktree ') && spaceReclaimPathKey(line.slice(9)) === want)
}

/** Deleting a clone would orphan its linked worktrees and whatever only they hold. */
async function refuseIfOtherWorktrees(clonePath: string): Promise<SpaceReclaimApplyResult | null> {
  const listed = await runSpaceReclaimGit(['worktree', 'list', '--porcelain'], clonePath)
    .then(({ stdout }) => stdout.split('\n').filter((line) => line.startsWith('worktree ')).length)
    .catch(() => null)
  if (listed === 1) {
    return null
  }
  return {
    ok: false,
    reason: 'has-work',
    message:
      listed === null
        ? 'Git could not list the worktrees of this checkout.'
        : 'Other worktrees still use this checkout.'
  }
}

async function removeGitWorktree(
  worktreePath: string,
  gitCwd: string
): Promise<SpaceReclaimApplyResult | null> {
  const info = await lstat(worktreePath).catch(() => null)
  if (!info || info.isSymbolicLink()) {
    return CHANGED
  }
  const atRisk = await refuseIfWorkAtRisk(worktreePath)
  if (atRisk) {
    return atRisk
  }
  // Run from the shared git dir: a worktree cannot remove itself from inside.
  const cwd = gitCwd === worktreePath ? await gitCommonDir(worktreePath) : gitCwd
  if (!(await isListedWorktree(cwd, worktreePath))) {
    return CHANGED
  }
  // No --force: git itself refuses a checkout with changes or untracked files.
  // Filters from the worktree's own config too: git status runs inside it during the removal.
  await runSpaceReclaimGit(['worktree', 'remove', worktreePath], cwd, undefined, [worktreePath])
  return null
}

async function removeUnder(path: string, root: string, idleDays: number | null): Promise<boolean> {
  const target = await resolveSpaceReclaimTarget(path, root)
  if (!target || !(await stillIdle(target, idleDays))) {
    return false
  }
  // rm unlinks links inside the tree; it never follows them.
  await rm(target, { recursive: true })
  return true
}

/** Runs one planned removal; never forces git, and rechecks the target just before it. */
export async function applySpaceReclaimPlan(
  plan: SpaceReclaimPlan
): Promise<SpaceReclaimApplyResult> {
  const { removal, candidate } = plan
  try {
    switch (removal.kind) {
      case 'none':
        return { ok: false, reason: 'not-found', message: 'Nothing to remove here.' }
      case 'git-worktree': {
        const refused = await removeGitWorktree(removal.worktreePath, removal.gitCwd)
        return refused ?? { ok: true, freedBytes: candidate.sizeBytes }
      }
      case 'clone': {
        if (!(await resolveSpaceReclaimTarget(removal.path, removal.root))) {
          return CHANGED
        }
        const atRisk =
          (await refuseIfOtherWorktrees(removal.path)) ??
          (await refuseIfWorkAtRisk(removal.path, true))
        if (atRisk) {
          return atRisk
        }
        return (await removeUnder(removal.path, removal.root, removal.idleDays))
          ? { ok: true, freedBytes: candidate.sizeBytes }
          : CHANGED
      }
      case 'folder':
        if (await holdsNestedCheckout(removal.path)) {
          return CHANGED
        }
        return (await removeUnder(removal.path, removal.root, removal.idleDays))
          ? { ok: true, freedBytes: candidate.sizeBytes }
          : CHANGED
      case 'paths': {
        let removed = 0
        for (const path of removal.paths) {
          if (await removeUnder(path, removal.root, removal.idleDays)) {
            removed += 1
          }
        }
        return removed > 0 ? { ok: true, freedBytes: candidate.sizeBytes } : CHANGED
      }
    }
  } catch (error) {
    return failed(error)
  }
}

export type SpaceReclaimApplied = {
  result: SpaceReclaimApplyResult
  candidate: SpaceReclaimCandidate | null
}

/** Applies a candidate from the named recent scan; ids that scan never offered are refused. */
export async function applySpaceReclaimCandidate(
  scanId: string,
  candidateId: string
): Promise<SpaceReclaimApplied> {
  const plan = takeSpaceReclaimPlan(scanId, candidateId)
  if (!plan || plan.candidate.action === null || plan.candidate.action === 'remove-worktree') {
    return {
      result: {
        ok: false,
        reason: 'not-found',
        message: 'Scan again: this item is no longer listed.'
      },
      candidate: null
    }
  }
  return { result: await applySpaceReclaimPlan(plan), candidate: plan.candidate }
}
