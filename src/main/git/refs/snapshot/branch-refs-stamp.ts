import { readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { mapWithConcurrency } from '#shared/concurrency/map-with-concurrency'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { wslDistroForCommand } from '#shared/file-access/wsl-paths'
import type { BranchSnapshotIdentity } from './branch-ref-snapshot-identity'

// Past this, checking costs more than it saves and the list only expires by age.
const MAX_REF_FOLDERS = 256
// Leaves file threads for everything else when a mount stalls.
const STAT_CONCURRENCY = 2
// Two changes this close together can carry the same time.
const CLOCK_TICK_MS = 50

/** How each place where Git records branches looked just before they were read. */
export type BranchRefsStamp = { places: ReadonlyMap<string, string>; tooRecent: boolean }

type Place = { text: string; changedAtMs: number; isFolder: boolean }

async function readPlace(path: string): Promise<Place> {
  try {
    const entry = await stat(path)
    const text = `${entry.mtimeMs}:${entry.ino}:${entry.size}`
    return { text, changedAtMs: entry.mtimeMs, isFolder: entry.isDirectory() }
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return { text: '-', changedAtMs: -Infinity, isFolder: false }
    }
    throw error
  }
}

/**
 * Git replaces a ref file by renaming, so its folder's time changes with every branch it holds.
 * Null when the branches can't be checked cheaply; a WSL share is never touched for this.
 */
export async function readBranchRefsStamp({
  commonDir,
  git
}: BranchSnapshotIdentity): Promise<BranchRefsStamp | null> {
  if (wslDistroForCommand(commonDir, git.wslDistro)) {
    return null
  }
  const startedAt = Date.now()
  const places = new Map<string, string>()
  let newestMs = -Infinity
  const note = async (path: string): Promise<boolean> => {
    const { text, changedAtMs, isFolder } = await readPlace(path)
    places.set(path, text)
    newestMs = Math.max(newestMs, changedAtMs)
    return isFolder
  }
  try {
    await note(join(commonDir, 'packed-refs'))
    await note(join(commonDir, 'reftable', 'tables.list'))
    const folders = [join(commonDir, 'refs', 'heads'), join(commonDir, 'refs', 'remotes')]
    for (const folder of folders) {
      // Noted before it is listed, so a folder added in between still shows as a change. Reftable
      // repositories have a placeholder file at refs/heads.
      if (!(await note(folder))) {
        continue
      }
      for (const entry of await readdir(folder, { withFileTypes: true })) {
        if (entry.isDirectory()) {
          folders.push(join(folder, entry.name))
        }
      }
      if (folders.length > MAX_REF_FOLDERS) {
        return null
      }
    }
  } catch {
    return null
  }
  return { places, tooRecent: newestMs >= startedAt - CLOCK_TICK_MS }
}

export async function haveBranchRefsChanged({
  places,
  tooRecent
}: BranchRefsStamp): Promise<boolean> {
  if (tooRecent) {
    return true
  }
  try {
    const same = await mapWithConcurrency(
      [...places],
      STAT_CONCURRENCY,
      async ([path, text]) => (await readPlace(path)).text === text
    )
    return same.includes(false)
  } catch {
    return true
  }
}
