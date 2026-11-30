import { access, mkdir, rename } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { deleteFishHistoryFileAsync, resolveFishHistoryDir } from './fish-history-session'
import { readHistoryMetaAsync } from './terminal-history'
import { PENDING_DELETE_DIR_NAME } from './terminal-history-paths'
import {
  scheduleHistoryTreeRemoval,
  wslDistroForHistoryRoot
} from './terminal-history-deletion'

async function tombstoneHistoryTreeAsync(dir: string, historyRoot: string): Promise<string | null> {
  try {
    await access(dir)
  } catch {
    return null
  }
  const pendingRoot = join(historyRoot, PENDING_DELETE_DIR_NAME)
  try {
    await mkdir(pendingRoot, { recursive: true })
    const tombstone = join(
      pendingRoot,
      `${basename(dir)}.${Date.now()}.${Math.random().toString(16).slice(2)}`
    )
    await rename(dir, tombstone)
    return tombstone
  } catch (err) {
    console.warn(
      `[pty:history] Failed to tombstone history dir: ${err instanceof Error ? err.message : String(err)}`
    )
    return null
  }
}

/** Async counterpart to scheduleWorktreeHistoryTreeDeletion for timer/GC paths. */
export async function scheduleWorktreeHistoryTreeDeletionAsync(
  dir: string,
  historyRoot: string
): Promise<boolean> {
  const meta = await readHistoryMetaAsync(dir)
  const wslDistro = wslDistroForHistoryRoot(historyRoot)
  if (meta?.fishSession && !wslDistro) {
    await deleteFishHistoryFileAsync(meta.fishSession, [
      ...(meta.fishHistoryDir ? [meta.fishHistoryDir] : []),
      resolveFishHistoryDir()
    ])
  }
  const tombstone = await tombstoneHistoryTreeAsync(dir, historyRoot)
  if (!tombstone) {
    return false
  }
  scheduleHistoryTreeRemoval(tombstone, wslDistro)
  return true
}
