import { readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Store } from '../../persistence/loading-store/store'
import { getHistoryRoot, listWslHistoryRootsAsync } from '../../pty/history/terminal-history-paths'
import { hashWorktreeId } from '../../pty/history/terminal-history-id'
import { durableWriteTempPath, writeTempFileDurable } from '../../filesystem/durable-file-write'
import { isWslUncPath } from '../../../shared/file-access/wsl-paths'
import { splitWorktreeId } from '../../../shared/worktree/id'
import { readAllWorktreeMetaForRepo } from '../../persistence/host-qualified-worktree-meta'
import { createSessionWorktreeLookup } from './session-worktree-ids-for-repo'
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
  const histories = [...moved, ...renamedDistroRepoHistories(store)]
  if (histories.length === 0) {
    return moved
  }
  for (const root of await shellHistoryRoots()) {
    for (const [oldId, newId] of histories) {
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

/** Earlier versions renamed a distro repo's `C:\…` history to the `C:/…` hash, whose id no listing uses. */
function renamedDistroRepoHistories(store: Store): [string, string][] {
  const sessionIdsForRepo = createSessionWorktreeLookup(store)
  return store.getRepos().flatMap((repo) => {
    if (!isWslUncPath(repo.path)) {
      return []
    }
    const ids = new Set([
      ...Object.keys(readAllWorktreeMetaForRepo(store, repo)),
      ...sessionIdsForRepo(repo.id)
    ])
    return [...ids].flatMap((id): [string, string][] =>
      /^[A-Za-z]:\\/.test(splitWorktreeId(id)?.worktreePath ?? '')
        ? [[id.replace(/\\/g, '/'), id]]
        : []
    )
  })
}

async function moveShellHistory(root: string, oldId: string, newId: string): Promise<void> {
  const from = join(root, hashWorktreeId(oldId))
  const to = join(root, hashWorktreeId(newId))
  if (!(await exists(from))) {
    return
  }
  if (await exists(to)) {
    await prependShellHistory(from, to)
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

/** The old folder stays: a terminal that outlived the last run still writes its history there. */
async function prependShellHistory(from: string, to: string): Promise<void> {
  for (const name of ['bash_history', 'zsh_history']) {
    const [source, target] = [join(from, name), join(to, name)]
    if (!(await exists(source))) {
      continue
    }
    if (!(await exists(target))) {
      await rename(source, target)
      continue
    }
    const older = await readFile(source)
    const before = await stat(target)
    const newer = await readFile(target)
    // A crash before the removal below leaves the older lines already in front.
    if (!newer.subarray(0, older.length).equals(older)) {
      const newline = older.length > 0 && older.at(-1) !== 0x0a ? '\n' : ''
      const temp = durableWriteTempPath(target)
      try {
        await writeTempFileDurable(temp, Buffer.concat([older, Buffer.from(newline), newer]), 0o600)
        const now = await stat(target)
        if (now.size !== before.size || now.mtimeMs !== before.mtimeMs) {
          // A live shell wrote meanwhile; the next start tries again.
          continue
        }
        await rename(temp, target)
      } finally {
        await rm(temp, { force: true }).catch(() => {})
      }
    }
    await rm(source, { force: true })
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
