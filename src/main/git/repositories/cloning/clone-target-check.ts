import { basename, join } from 'node:path'
import { lstat, readdir } from 'node:fs/promises'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { CloneTargetArgs, CloneTargetCheck } from '#shared/git/clone/clone-target-check'
import { isFolderRepo } from '#shared/repository/repo-kind'
import type { Repo } from '#shared/repository/repo-types'
import {
  cloneUrlFromPaste,
  deriveCloneOwnerFromUrl,
  deriveValidatedClonePath,
  getSavedProjectPathKeys
} from './repo-clone-path'
import { reuseSavedCloneTarget } from './saved-clone-target'
import { isFileMissing } from '#shared/errors/errno-code'

/** Finds the project saved at any of these path keys on the clone's host. */
export type FindSavedCloneProject = (pathKeys: string[]) => Repo | undefined

const MAX_NUMBERED_SUGGESTIONS = 20

/** Git refuses a non-empty destination, and reuseSavedCloneTarget refuses another repository's project. */
async function findCloneTargetConflict(
  clonePath: string,
  url: string,
  findSaved: FindSavedCloneProject,
  hostId: ExecutionHostId
): Promise<'other-repository' | 'not-empty' | null> {
  const pathKeys = await getSavedProjectPathKeys(clonePath)
  const saved = findSaved(pathKeys)
  if (saved && !isFolderRepo(saved)) {
    try {
      if (await reuseSavedCloneTarget(() => findSaved(pathKeys), url, hostId)) {
        return null
      }
    } catch {
      return 'other-repository'
    }
  }
  return (await isNonEmptyPath(clonePath)) ? 'not-empty' : null
}

async function isNonEmptyPath(path: string): Promise<boolean> {
  try {
    const stats = await lstat(path)
    return !stats.isDirectory() || (await readdir(path)).length > 0
  } catch (error) {
    // Only a missing path is free; unreadable or malformed parents will reject the clone.
    return !isFileMissing(error)
  }
}

async function suggestFreeFolderName(
  args: CloneTargetArgs,
  folderName: string,
  findSaved: FindSavedCloneProject,
  hostId: ExecutionHostId
): Promise<string | null> {
  const owner = deriveCloneOwnerFromUrl(args.url)
  const candidates = [
    ...(owner ? [`${folderName}-${owner}`] : []),
    ...Array.from({ length: MAX_NUMBERED_SUGGESTIONS }, (_, i) => `${folderName}-${i + 2}`)
  ]
  for (const candidate of candidates) {
    // A candidate already holding this repository's project is fine: the clone reuses it.
    const path = join(args.destination, candidate)
    if (!(await findCloneTargetConflict(path, args.url, findSaved, hostId))) {
      return candidate
    }
  }
  return null
}

export async function checkCloneTarget(
  requested: CloneTargetArgs,
  findSaved: FindSavedCloneProject,
  hostId: ExecutionHostId
): Promise<CloneTargetCheck> {
  const url = await cloneUrlFromPaste(requested.url, requested.destination)
  const args = { ...requested, url }
  const clonePath = deriveValidatedClonePath(args)
  const folderName = basename(clonePath)
  const reason = await findCloneTargetConflict(clonePath, args.url, findSaved, hostId)
  if (!reason) {
    const existing = await lstat(clonePath).catch(() => null)
    return existing?.isDirectory()
      ? { status: 'free', folderName, existingDirectory: true }
      : { status: 'free', folderName }
  }
  return {
    status: 'taken',
    folderName,
    reason,
    suggestedFolderName: await suggestFreeFolderName(args, folderName, findSaved, hostId)
  }
}
