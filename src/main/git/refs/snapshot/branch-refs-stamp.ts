import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import { mapWithConcurrency } from '#shared/concurrency/map-with-concurrency'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { wslDistroForCommand } from '#shared/file-access/wsl-paths'
import type { BranchRef } from './branch-ref-snapshot-data'
import type { BranchSnapshotIdentity } from './branch-ref-snapshot-identity'

// Past this, checking costs more than it saves and the list only expires by age.
const MAX_REF_FOLDERS = 256
const STAT_CONCURRENCY = 8

/** Where Git records branches, and how each place looked when they were read. */
export type BranchRefsStamp = {
  paths: readonly string[]
  value: string
  changedDuringRead: boolean
}

/** Git replaces a ref file by renaming, so its folder's time changes with every branch it holds. */
function branchRefPaths(commonDir: string, refs: readonly BranchRef[]): string[] | null {
  const folders = new Set(['refs/heads', 'refs/remotes'])
  for (const { refName } of refs) {
    let folder = refName.slice(0, refName.lastIndexOf('/'))
    while (!folders.has(folder)) {
      folders.add(folder)
      folder = folder.slice(0, folder.lastIndexOf('/'))
    }
    if (folders.size > MAX_REF_FOLDERS) {
      return null
    }
  }
  return ['packed-refs', 'reftable/tables.list', ...folders].map((path) => join(commonDir, path))
}

async function readPaths(
  paths: readonly string[]
): Promise<{ value: string; newestMs: number } | null> {
  try {
    const entries = await mapWithConcurrency(paths, STAT_CONCURRENCY, async (path) => {
      try {
        const { mtimeMs, ino, size } = await stat(path)
        return { text: `${mtimeMs}:${ino}:${size}`, mtimeMs }
      } catch (error) {
        if (isDefinitiveAbsence(error)) {
          return { text: '-', mtimeMs: -Infinity }
        }
        throw error
      }
    })
    return {
      value: entries.map(({ text }) => text).join('|'),
      newestMs: Math.max(...entries.map(({ mtimeMs }) => mtimeMs))
    }
  } catch {
    return null
  }
}

/** Null when the branches can't be checked cheaply; a WSL share is never touched for this. */
export async function readBranchRefsStamp(
  identity: BranchSnapshotIdentity,
  refs: readonly BranchRef[],
  readStartedAt: number
): Promise<BranchRefsStamp | null> {
  if (wslDistroForCommand(identity.commonDir, identity.git.wslDistro)) {
    return null
  }
  const paths = branchRefPaths(identity.commonDir, refs)
  const read = paths && (await readPaths(paths))
  return read
    ? { paths, value: read.value, changedDuringRead: read.newestMs >= readStartedAt }
    : null
}

export async function haveBranchRefsChanged(stamp: BranchRefsStamp): Promise<boolean> {
  return stamp.changedDuringRead || (await readPaths(stamp.paths))?.value !== stamp.value
}
