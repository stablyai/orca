// Rename worktrees aside to a unique same-volume sibling before recursive deletion, and sweep crash leftovers.

import { randomUUID } from 'node:crypto'
import {
  lstat,
  lstatBigInt,
  readdir,
  readdirWithFileTypes,
  rename,
  rmdir
} from '../../filesystem/asar-transparent-fs'
import { join } from 'node:path'
import { removeHostTree, toHostRemovalPath } from '../../filesystem/host-tree-removal'
import { describeRemovalFailure } from '../../filesystem/host-tree-removal-failure'
import { isFolderRepo } from '../../../shared/repository/repo-kind'
import { differentCheckoutAtPathError } from '../../../shared/worktree/removal/removal'
import {
  computeWorkspaceRoot,
  getWorktreePathSettings
} from '../../ipc/worktrees/paths/worktree-logic'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import type { Repo } from '../../../shared/repository/repo-types'
import { parseWslPath } from '../../wsl/filesystem/unc-path-access'
import { getRepoRoutingConnectionId } from '../../../shared/execution-host/execution-host'
import { getErrorCode } from '../../git/worktrees/worktree-operation-options'
import { getPathOps } from './worktree-removal-home-guard'
import { readCheckoutMarkerState } from './worktree-removal-gitdir-identity'

export const WORKTREE_TRASH_DIR_NAME = '.orca-worktree-trash'
export const WORKTREE_TRASH_SIBLING_PREFIX = '.orca-trash-'

// Only names produced by the retired rename scheme qualify for legacy cleanup.
const TRASH_ENTRY_PATTERN = /^wt-\d+-[0-9a-f]{8}$/
const WORKTREE_TRASH_SIBLING_PATTERN =
  /^\.orca-trash-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const TRASH_SWEEP_MAX_CONTAINERS = 200

export type WorktreeTrashRenameVerification = {
  expectedRoot?: string
  expectedMarker?: string
}

export type SweepWorktreeTrashOptions = {
  tryClaim?: (trashPath: string) => (() => void) | null
  signal?: AbortSignal
}

export function isWorktreeTrashPath(targetPath: string): boolean {
  const pathOps = getPathOps(targetPath)
  return WORKTREE_TRASH_SIBLING_PATTERN.test(pathOps.basename(targetPath))
}

export async function removeWorktreeTrashPath(
  trashPath: string,
  signal?: AbortSignal
): Promise<void> {
  if (!isWorktreeTrashPath(trashPath)) {
    throw new Error(`Refusing to delete non-trash worktree path: ${trashPath}`)
  }
  await removeHostTree(trashPath, { signal })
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

async function verifyCheckoutIdentity(
  targetPath: string,
  originalPath: string,
  verify: WorktreeTrashRenameVerification
): Promise<boolean> {
  const hostPath = toHostRemovalPath(targetPath)
  let stats
  try {
    stats = await lstatBigInt(hostPath)
  } catch (error) {
    const code = getErrorCode(error)
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      return false
    }
    throw describeRemovalFailure(error)
  }
  if (stats.isSymbolicLink() || !stats.isDirectory()) {
    throw differentCheckoutAtPathError(originalPath)
  }
  if (
    verify.expectedRoot !== undefined &&
    stats.dev !== undefined &&
    stats.ino !== undefined &&
    `${stats.dev}:${stats.ino}` !== verify.expectedRoot
  ) {
    throw differentCheckoutAtPathError(originalPath)
  }
  if (verify.expectedMarker !== undefined) {
    const marker = await readCheckoutMarkerState(targetPath)
    if (marker.kind !== 'file' || marker.identity !== verify.expectedMarker) {
      throw differentCheckoutAtPathError(originalPath)
    }
  }
  return true
}

/** Atomically move a real directory to a unique sibling on the same volume; fail safe if rename fails. */
export async function renameDirectoryToWorktreeTrash(
  worktreePath: string,
  verify?: WorktreeTrashRenameVerification
): Promise<string | null> {
  const hostSource = toHostRemovalPath(worktreePath)
  let stats
  try {
    stats = await lstatBigInt(hostSource)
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
  if (verify) {
    if (!(await verifyCheckoutIdentity(worktreePath, worktreePath, verify))) {
      return null
    }
  }
  const trashPath = createWorktreeTrashSiblingPath(worktreePath)
  const hostTrash = toHostRemovalPath(trashPath)
  try {
    await rename(hostSource, hostTrash)
  } catch (error) {
    if (getErrorCode(error) === 'ENOENT') {
      return null
    }
    throw describeRemovalFailure(error)
  }
  if (verify) {
    try {
      const stillMatches = await verifyCheckoutIdentity(trashPath, worktreePath, verify)
      if (!stillMatches) {
        return null
      }
    } catch (error) {
      // A replacement slipped in right before rename; restore it so nothing is lost.
      await rename(hostTrash, hostSource).catch(() => {})
      throw error
    }
  }
  return trashPath
}

/** Delete leftover sibling `.orca-trash-*` directories and legacy trash entries from prior runs. */
export async function sweepStaleWorktreeTrash(
  workspaceRoots: readonly string[],
  options: SweepWorktreeTrashOptions = {}
): Promise<{ removed: number }> {
  let removed = 0
  const { tryClaim, signal } = options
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
      const releaseClaim = tryClaim ? tryClaim(entryPath) : () => {}
      if (!releaseClaim) {
        continue
      }
      try {
        const entryStat = await lstat(toHostRemovalPath(entryPath))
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
    let entries
    try {
      entries = await readdirWithFileTypes(toHostRemovalPath(workspaceRoot))
    } catch {
      continue
    }
    let containerCount = 0
    for (const entry of entries) {
      if (containerCount >= TRASH_SWEEP_MAX_CONTAINERS) {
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
      const containerPath = join(workspaceRoot, entry.name)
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
