import { readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Store } from '../../persistence/loading-store/store'
import { getHistoryRoot, listWslHistoryRootsAsync } from '../../pty/history/terminal-history-paths'
import { hashWorktreeId } from '../../pty/history/terminal-history-id'
import { durableWriteTempPath, writeTempFileDurable } from '../../filesystem/durable-file-write'
import { isWslUncPath } from '../../../shared/file-access/wsl-paths'
import { splitWorktreeId } from '../../../shared/worktree/id'
import { readAllWorktreeMetaForRepo } from '../../persistence/host-qualified-worktree-meta'
import { windowsDriveSeparatorKey } from '../../../shared/terminal/pty/lifecycle/pty-session-id-format'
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
  // One pass per old id: `moved` names it too, and a distro repo's `C:/…` id.
  const histories = new Map([
    ...earlierRekeyedHistories(store),
    ...moved,
    ...renamedDistroRepoHistories(store)
  ])
  if (histories.size === 0) {
    return moved
  }
  for (const root of await shellHistoryRoots()) {
    // Listed once: prior ids are kept forever, so a stat for each would slow every launch.
    const folders = new Set(await readdir(root).catch(() => []))
    for (const [oldId, newId] of histories) {
      if (!folders.has(hashWorktreeId(oldId))) {
        continue
      }
      // A later id may move on from the folder this one creates.
      folders.add(hashWorktreeId(newId))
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

/** Ids an earlier start re-keyed: a crash, a locked file or a surviving shell can leave history behind. */
function earlierRekeyedHistories(store: Store): [string, string][] {
  const all = store.getAllWorktreeMeta()
  return Object.entries(all).flatMap(([id, { priorWorktreeIds = [] }]) =>
    priorWorktreeIds
      .filter(
        (prior) =>
          !(prior in all) && windowsDriveSeparatorKey(prior) === windowsDriveSeparatorKey(id)
      )
      .map((prior): [string, string] => [prior, id])
  )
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
  // The merged folder is gone: what a crash left taken belongs back in front of its own file.
  for (const name of HISTORY_FILES) {
    if (!(await prependTakenHistory(takenPath(join(from, name)), join(from, name)))) {
      return
    }
  }
  await rename(from, to)
  // The history sweep keeps a folder whose meta names a live worktree.
  const metaPath = join(to, 'meta.json')
  const meta: unknown = await readFile(metaPath, 'utf8').then(JSON.parse, () => null)
  if (meta && typeof meta === 'object' && 'worktreeId' in meta && meta.worktreeId === oldId) {
    await writeFile(metaPath, JSON.stringify({ ...meta, worktreeId: newId }), { mode: 0o600 })
  }
}

const HISTORY_FILES = ['bash_history', 'zsh_history']
const takenPath = (source: string): string => `${source}.merging`

/** The old folder stays: a terminal that outlived the last run still writes its history there. */
async function prependShellHistory(from: string, to: string): Promise<void> {
  for (const name of HISTORY_FILES) {
    const [source, target] = [join(from, name), join(to, name)]
    const taken = takenPath(source)
    // What an unfinished merge took goes first; taking more now would overwrite it.
    if (!(await prependTakenHistory(taken, target)) || !(await exists(source))) {
      continue
    }
    // Taken before it is read: a line written from here on starts a new file, merged at the next start.
    await rename(source, taken)
    await prependTakenHistory(taken, target)
  }
}

/** False when `taken` has to wait for the next start. */
async function prependTakenHistory(taken: string, target: string): Promise<boolean> {
  if (!(await exists(taken))) {
    return true
  }
  if (!(await exists(target))) {
    await rename(taken, target)
    return true
  }
  const lines = await readFile(taken)
  const older =
    lines.length > 0 && lines.at(-1) !== 0x0a ? Buffer.concat([lines, Buffer.from('\n')]) : lines
  const before = await stat(target)
  const newer = await readFile(target)
  // A crash before the removal below leaves the older lines already in front.
  if (!newer.subarray(0, older.length).equals(older)) {
    const temp = durableWriteTempPath(target)
    try {
      await writeTempFileDurable(temp, Buffer.concat([older, newer]), 0o600)
      const now = await stat(target)
      if (now.size !== before.size || now.mtimeMs !== before.mtimeMs) {
        // A live shell wrote meanwhile; the next start tries again.
        return false
      }
      await rename(temp, target)
    } finally {
      await rm(temp, { force: true }).catch(() => {})
    }
  }
  await rm(taken, { force: true })
  return true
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
