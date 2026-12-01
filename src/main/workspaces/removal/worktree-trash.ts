// Rename worktrees aside to a unique same-volume sibling before recursive deletion, and sweep crash leftovers.

import { lstat, readdir, readdirWithFileTypes, rmdir } from '../../filesystem/asar-transparent-fs'
import { join } from 'node:path'
import { removeHostTree, toHostRemovalPath } from '../../filesystem/host-tree-removal'
import { isFolderRepo } from '../../../shared/repository/repo-kind'
import {
  computeWorkspaceRoot,
  getWorktreePathSettings
} from '../../ipc/worktrees/paths/worktree-logic'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import type { Repo } from '../../../shared/repository/repo-types'
import { parseWslPath } from '../../wsl/filesystem/unc-path-access'
import { getRepoRoutingConnectionId } from '../../../shared/execution-host/execution-host'
import { getPathOps } from './worktree-removal-home-guard'
import { WORKTREE_TRASH_SIBLING_PATTERN } from './worktree-trash-rename'

export {
  createWorktreeTrashSiblingPath,
  isWorktreeTrashPath,
  removeWorktreeTrashPath,
  renameDirectoryToWorktreeTrash,
  WORKTREE_TRASH_SIBLING_PREFIX,
  type WorktreeTrashRenameVerification
} from './worktree-trash-rename'

export const WORKTREE_TRASH_DIR_NAME = '.orca-worktree-trash'

// Only names produced by the retired rename scheme qualify for legacy cleanup.
const TRASH_ENTRY_PATTERN = /^wt-\d+-[0-9a-f]{8}$/
const LEGACY_TRASH_SWEEP_MAX_CONTAINERS = 200

export type SweepWorktreeTrashOptions = {
  isOwned?: (trashPath: string) => boolean
  isProtected?: (trashPath: string) => boolean
  tryClaim?: (trashPath: string) => (() => void) | null
  signal?: AbortSignal
}

/** Delete leftover sibling `.orca-trash-*` directories and legacy trash entries from prior runs. */
export async function sweepStaleWorktreeTrash(
  workspaceRoots: readonly string[],
  options: SweepWorktreeTrashOptions = {}
): Promise<{ removed: number }> {
  let removed = 0
  const { isOwned, isProtected, tryClaim, signal } = options
  const { parentDirs, legacyTrashRoots } = await collectTrashSweepTargets(workspaceRoots)
  for (const parentDir of parentDirs) {
    if (signal?.aborted) {
      break
    }
    let entries
    try {
      entries = await readdirWithFileTypes(toHostRemovalPath(parentDir))
    } catch {
      continue
    }
    for (const entry of entries) {
      if (signal?.aborted) {
        break
      }
      if (
        !WORKTREE_TRASH_SIBLING_PATTERN.test(entry.name) ||
        entry.isSymbolicLink() ||
        !entry.isDirectory()
      ) {
        continue
      }
      const entryPath = join(parentDir, entry.name)
      const hostEntryPath = toHostRemovalPath(entryPath)
      if (!isOwned?.(entryPath)) {
        console.warn(`[worktrees] Leaving unrecorded worktree trash directory at ${entryPath}`)
        continue
      }
      if (isProtected?.(entryPath)) {
        continue
      }
      const releaseClaim = tryClaim ? tryClaim(entryPath) : () => {}
      if (!releaseClaim) {
        continue
      }
      try {
        const entryStat = await lstat(hostEntryPath)
        if (!entryStat.isDirectory() || entryStat.isSymbolicLink()) {
          continue
        }
        await removeHostTree(entryPath, { signal })
        removed += 1
      } catch (error) {
        if (!signal?.aborted) {
          console.warn(`[worktrees] Failed to sweep leftover worktree at ${entryPath}`, error)
        }
      } finally {
        releaseClaim()
      }
    }
  }
  for (const trashRoot of legacyTrashRoots) {
    if (signal?.aborted) {
      break
    }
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
      if (signal?.aborted) {
        break
      }
      if (!TRASH_ENTRY_PATTERN.test(entry)) {
        continue
      }
      try {
        await removeHostTree(join(trashRoot, entry), { signal })
        removed += 1
      } catch (error) {
        if (!signal?.aborted) {
          console.warn(
            `[worktrees] Failed to sweep leftover worktree at ${trashRoot}/${entry}`,
            error
          )
        }
      }
    }
    if (!signal?.aborted) {
      await rmdir(toHostRemovalPath(trashRoot)).catch(() => {})
    }
  }
  if (removed > 0) {
    console.log(`[worktrees] Swept ${removed} leftover worktree director(ies) from a previous run`)
  }
  return { removed }
}

/** Sweep every supplied root directly for sibling trash; keep legacy one-level-down discovery for older trash roots. */
async function collectTrashSweepTargets(workspaceRoots: readonly string[]): Promise<{
  parentDirs: string[]
  legacyTrashRoots: string[]
}> {
  const parentDirs = new Set<string>()
  const legacyTrashRoots = new Set<string>()
  for (const workspaceRoot of new Set(workspaceRoots)) {
    parentDirs.add(workspaceRoot)
    legacyTrashRoots.add(join(workspaceRoot, WORKTREE_TRASH_DIR_NAME))
    let entries
    try {
      entries = await readdirWithFileTypes(toHostRemovalPath(workspaceRoot))
    } catch {
      continue
    }
    let containerCount = 0
    for (const entry of entries) {
      if (containerCount >= LEGACY_TRASH_SWEEP_MAX_CONTAINERS) {
        break
      }
      if (
        !entry.isDirectory() ||
        entry.isSymbolicLink() ||
        entry.name === WORKTREE_TRASH_DIR_NAME ||
        WORKTREE_TRASH_SIBLING_PATTERN.test(entry.name)
      ) {
        continue
      }
      containerCount += 1
      legacyTrashRoots.add(join(workspaceRoot, entry.name, WORKTREE_TRASH_DIR_NAME))
    }
  }
  return {
    parentDirs: [...parentDirs],
    legacyTrashRoots: [...legacyTrashRoots]
  }
}

/** Workspace roots and known nested repo containers of local git repos — every place Orca creates worktree trash. */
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
        const pathOps = getPathOps(repo.path)
        const repoName = pathOps.basename(repo.path).replace(/\.git$/, '')
        if (repoName && repoName !== '.' && repoName !== '..') {
          roots.add(pathOps.join(workspaceRoot, repoName))
        }
      }
    } catch {
      // A repo with an unusable configured base path simply has no trash root to sweep.
    }
  }
  return [...roots]
}
