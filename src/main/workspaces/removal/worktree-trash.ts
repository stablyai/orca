// Rename worktrees aside to a unique same-volume sibling before recursive deletion, and sweep crash leftovers.

import { randomUUID } from 'node:crypto'
import { lstat, readdir, rename, rmdir } from '../../filesystem/asar-transparent-fs'
import { join } from 'node:path'
import { removeHostTree, toHostRemovalPath } from '../../filesystem/host-tree-removal'
import { describeRemovalFailure } from '../../filesystem/host-tree-removal-failure'
import { isFolderRepo } from '../../../shared/repository/repo-kind'
import {
  computeWorkspaceRoot,
  getWorktreePathSettings
} from '../../ipc/worktrees/paths/worktree-logic'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import type { Repo } from '../../../shared/repository/repo-types'
import { parseWslPath } from '../../wsl/filesystem/unc-path-access'
import { getRepoRoutingConnectionId } from '../../../shared/execution-host/execution-host'
import { canonicalWorktreePath } from '../../git/worktrees/catalog/worktree-path-comparison'
import { getErrorCode } from '../../git/worktrees/worktree-operation-options'
import { getPathOps } from './worktree-removal-home-guard'

export const WORKTREE_TRASH_DIR_NAME = '.orca-worktree-trash'
export const WORKTREE_TRASH_SIBLING_PREFIX = '.orca-trash-'

// Only names produced by the retired rename scheme qualify for legacy cleanup.
const TRASH_ENTRY_PATTERN = /^wt-\d+-[0-9a-f]{8}$/
const WORKTREE_TRASH_SIBLING_PATTERN =
  /^\.orca-trash-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const TRASH_SWEEP_MAX_CONTAINERS = 200

export function isWorktreeTrashPath(targetPath: string): boolean {
  const pathOps = getPathOps(targetPath)
  return WORKTREE_TRASH_SIBLING_PATTERN.test(pathOps.basename(targetPath))
}

export function createWorktreeTrashSiblingPath(worktreePath: string): string {
  const pathOps = getPathOps(worktreePath)
  const normalized = pathOps.resolve(worktreePath)
  const parent = pathOps.dirname(normalized)
  if (!parent || parent === normalized) {
    throw new Error(`Refusing to delete protected worktree path: ${worktreePath}`)
  }
  return pathOps.join(parent, `${WORKTREE_TRASH_SIBLING_PREFIX}${randomUUID()}`)
}

/** Atomically move a real directory to a unique sibling on the same volume; fail safe if rename fails. */
export async function renameDirectoryToWorktreeTrash(worktreePath: string): Promise<string | null> {
  const hostSource = toHostRemovalPath(worktreePath)
  let stats
  try {
    stats = await lstat(hostSource)
  } catch (error) {
    const code = getErrorCode(error)
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      return null
    }
    throw describeRemovalFailure(error)
  }
  if (stats.isSymbolicLink() || !stats.isDirectory()) {
    throw new Error(`Refusing to delete unregistered worktree path: ${worktreePath}`)
  }
  if (isWorktreeTrashPath(worktreePath)) {
    return worktreePath
  }
  const trashPath = createWorktreeTrashSiblingPath(worktreePath)
  try {
    await rename(hostSource, toHostRemovalPath(trashPath))
  } catch (error) {
    if (getErrorCode(error) === 'ENOENT') {
      return null
    }
    throw describeRemovalFailure(error)
  }
  return trashPath
}

/** Delete leftover sibling `.orca-trash-*` directories and legacy trash entries from prior runs. */
export async function sweepStaleWorktreeTrash(
  workspaceRoots: readonly string[],
  activeTrashPaths: ReadonlySet<string> = new Set()
): Promise<{ removed: number }> {
  let removed = 0
  const { parentDirs, legacyTrashRoots } = await collectTrashSweepTargets(workspaceRoots)
  for (const parentDir of parentDirs) {
    let entries: string[]
    try {
      entries = await readdir(toHostRemovalPath(parentDir))
    } catch {
      continue
    }
    for (const entry of entries) {
      if (!WORKTREE_TRASH_SIBLING_PATTERN.test(entry)) {
        continue
      }
      const entryPath = join(parentDir, entry)
      if (activeTrashPaths.has(canonicalWorktreePath(entryPath))) {
        continue
      }
      try {
        const entryStat = await lstat(toHostRemovalPath(entryPath))
        if (!entryStat.isDirectory() || entryStat.isSymbolicLink()) {
          continue
        }
        await removeHostTree(entryPath)
        removed += 1
      } catch (error) {
        console.warn(`[worktrees] Failed to sweep leftover worktree at ${entryPath}`, error)
      }
    }
  }
  for (const trashRoot of legacyTrashRoots) {
    let entries: string[]
    try {
      const trashRootStat = await lstat(toHostRemovalPath(trashRoot))
      if (!trashRootStat.isDirectory() || trashRootStat.isSymbolicLink()) {
        continue
      }
      entries = await readdir(toHostRemovalPath(trashRoot))
    } catch {
      continue
    }
    for (const entry of entries) {
      if (!TRASH_ENTRY_PATTERN.test(entry)) {
        continue
      }
      try {
        await removeHostTree(join(trashRoot, entry))
        removed += 1
      } catch (error) {
        console.warn(
          `[worktrees] Failed to sweep leftover worktree at ${trashRoot}/${entry}`,
          error
        )
      }
    }
    await rmdir(toHostRemovalPath(trashRoot)).catch(() => {})
  }
  if (removed > 0) {
    console.log(`[worktrees] Swept ${removed} leftover worktree director(ies) from a previous run`)
  }
  return { removed }
}

/** Trash siblings live beside worktrees: flat at the root, or one level down for nested layout. */
async function collectTrashSweepTargets(workspaceRoots: readonly string[]): Promise<{
  parentDirs: string[]
  legacyTrashRoots: string[]
}> {
  const parentDirs = new Set<string>()
  const legacyTrashRoots = new Set<string>()
  for (const workspaceRoot of new Set(workspaceRoots)) {
    parentDirs.add(workspaceRoot)
    legacyTrashRoots.add(join(workspaceRoot, WORKTREE_TRASH_DIR_NAME))
    let entryNames: string[] = []
    try {
      entryNames = await readdir(toHostRemovalPath(workspaceRoot))
    } catch {
      continue
    }
    let containerCount = 0
    for (const name of entryNames) {
      if (containerCount >= TRASH_SWEEP_MAX_CONTAINERS) {
        break
      }
      if (name === WORKTREE_TRASH_DIR_NAME || WORKTREE_TRASH_SIBLING_PATTERN.test(name)) {
        continue
      }
      const containerPath = join(workspaceRoot, name)
      const stat = await lstat(toHostRemovalPath(containerPath)).catch(() => null)
      if (!stat || !stat.isDirectory() || stat.isSymbolicLink()) {
        continue
      }
      containerCount += 1
      parentDirs.add(containerPath)
      legacyTrashRoots.add(join(containerPath, WORKTREE_TRASH_DIR_NAME))
    }
  }
  return {
    parentDirs: [...parentDirs],
    legacyTrashRoots: [...legacyTrashRoots]
  }
}

/** Workspace roots of local git repos — the only places Orca ever created worktree trash. */
export function collectWorktreeTrashSweepRoots(
  repos: readonly Repo[],
  settings: Pick<GlobalSettings, 'workspaceDir' | 'nestWorkspaces'>
): string[] {
  const roots = new Set<string>()
  for (const repo of repos) {
    if (getRepoRoutingConnectionId(repo) || isFolderRepo(repo) || parseWslPath(repo.path)) {
      continue
    }
    try {
      const workspaceRoot = computeWorkspaceRoot(repo.path, getWorktreePathSettings(repo, settings))
      if (!parseWslPath(workspaceRoot)) {
        roots.add(workspaceRoot)
      }
    } catch {
      // A repo with an unusable configured base path simply has no trash root to sweep.
    }
  }
  return [...roots]
}
