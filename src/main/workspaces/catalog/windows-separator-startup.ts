import { readFile, rename, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Store } from '../../persistence/loading-store/store'
import { getHistoryRoot, listWslHistoryRootsAsync } from '../../pty/history/terminal-history-paths'
import { hashWorktreeId } from '../../pty/history/terminal-history-id'
import { rekeyStoredWindowsSeparatorWorktreeIds } from './windows-separator-worktree-meta'

const exists = (path: string): Promise<boolean> =>
  stat(path).then(
    () => true,
    () => false
  )

/** Re-key stored `C:\…` worktree ids before anything hydrates, and move the shell history keyed
 *  by each id's hash with it so up-arrow history survives the upgrade (#57602). */
export async function rekeyWindowsSeparatorWorktreesAtStartup(
  store: Store,
  shellHistoryRoots: () => Promise<readonly string[]> = async () => [
    getHistoryRoot(),
    ...(await listWslHistoryRootsAsync())
  ]
): Promise<ReadonlyMap<string, string>> {
  let moved: Map<string, string>
  try {
    moved = rekeyStoredWindowsSeparatorWorktreeIds(store)
  } catch (error) {
    // Launch must never fail on this: listing-time adoption still re-keys later.
    console.error('[worktrees] startup re-key failed:', error)
    return new Map()
  }
  if (moved.size === 0) {
    return moved
  }
  for (const root of await shellHistoryRoots()) {
    for (const [oldId, newId] of moved) {
      try {
        await moveShellHistory(root, oldId, newId)
      } catch (error) {
        // A locked folder keeps its history under the old hash; the ids have still moved.
        console.warn('[worktrees] could not move shell history for a re-keyed worktree:', error)
      }
    }
  }
  return moved
}

async function moveShellHistory(root: string, oldId: string, newId: string): Promise<void> {
  const from = join(root, hashWorktreeId(oldId))
  const to = join(root, hashWorktreeId(newId))
  if (!(await exists(from)) || (await exists(to))) {
    return
  }
  await rename(from, to)
  // The history sweep keeps a folder whose meta names a live worktree.
  const metaPath = join(to, 'meta.json')
  const meta: unknown = await readFile(metaPath, 'utf8').then(JSON.parse, () => null)
  if (meta && typeof meta === 'object' && 'worktreeId' in meta && meta.worktreeId === oldId) {
    await writeFile(metaPath, JSON.stringify({ ...meta, worktreeId: newId }), { mode: 0o600 })
  }
}

/** Only the authoritative desktop store on Windows re-keys; a runtime or orcad store never writes. */
export async function rekeyWindowsSeparatorWorktreesForStartup(
  store: Store,
  context: { storageAuthority: string; platform?: NodeJS.Platform },
  shellHistoryRoots?: () => Promise<readonly string[]>
): Promise<ReadonlyMap<string, string>> {
  if (
    (context.platform ?? process.platform) !== 'win32' ||
    context.storageAuthority !== 'desktop'
  ) {
    return new Map()
  }
  return rekeyWindowsSeparatorWorktreesAtStartup(store, shellHistoryRoots)
}
