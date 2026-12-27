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
    if (folders.size === 0) {
      continue
    }
    for (const [oldId, newId] of histories) {
      const oldFolder = hashWorktreeId(oldId)
      if (!folders.has(oldFolder)) {
        continue
      }
      const newFolder = hashWorktreeId(newId)
      try {
        await moveShellHistory(join(root, oldFolder), join(root, newFolder), oldId, newId)
        folders.add(newFolder)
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

async function moveShellHistory(
  from: string,
  to: string,
  oldId: string,
  newId: string
): Promise<void> {
  const left = await readdir(from)
  if (await exists(to)) {
    await prependShellHistory(from, to, left)
    return
  }
  // The merged folder is gone: what a crash left taken belongs back in front of its own file.
  for (const name of HISTORY_FILES) {
    if (!(await prependTakenHistory(takenPaths(from, name, left), join(from, name)))) {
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
const TAKEN = '.merging'

/** What unfinished merges took, oldest first: `.merging`, `.merging1`, `.merging2`… */
function takenPaths(folder: string, name: string, left: readonly string[]): string[] {
  const order = (file: string): number => Number(file.slice(name.length + TAKEN.length))
  return left
    .filter((file) => file.startsWith(name + TAKEN))
    .toSorted((a, b) => order(a) - order(b))
    .map((file) => join(folder, file))
}

/** The old folder stays: a terminal that outlived the last run still writes its history there. */
async function prependShellHistory(
  from: string,
  to: string,
  left: readonly string[]
): Promise<void> {
  for (const name of HISTORY_FILES) {
    const taken = takenPaths(from, name, left)
    if (left.includes(name)) {
      const source = join(from, name)
      const last = taken.at(-1)
      const next = last ? Number(last.slice(source.length + TAKEN.length)) + 1 : ''
      // Taken before it is read: a line written from here on starts a new file, merged at the next start.
      await rename(source, `${source}${TAKEN}${next}`)
      taken.push(`${source}${TAKEN}${next}`)
    }
    await prependTakenHistory(taken, join(to, name))
  }
}

/** Puts every batch in `taken` in front of `target`, oldest first. False when they have to wait for the next start. */
async function prependTakenHistory(taken: readonly string[], target: string): Promise<boolean> {
  const waiting = [...taken]
  if (waiting.length > 0 && !(await exists(target))) {
    // The newest: the rest still goes in front of it.
    await rename(waiting.pop()!, target)
  }
  if (waiting.length === 0) {
    return true
  }
  const batches: Buffer[] = []
  for (const path of waiting) {
    const lines = await readFile(path)
    batches.push(
      lines.length > 0 && lines.at(-1) !== 0x0a ? Buffer.concat([lines, Buffer.from('\n')]) : lines
    )
  }
  const before = await stat(target)
  const newer = await readFile(target)
  // A crash before the removal below leaves the oldest batches already in front.
  let merged = batches.length
  let end = Buffer.concat(batches).length
  while (!newer.subarray(0, end).equals(Buffer.concat(batches.slice(0, merged)))) {
    merged--
    end -= batches[merged].length
  }
  if (merged < batches.length) {
    const temp = durableWriteTempPath(target)
    try {
      await writeTempFileDurable(
        temp,
        Buffer.concat([newer.subarray(0, end), ...batches.slice(merged), newer.subarray(end)]),
        0o600
      )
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
  // Newest first: a crash part way leaves only batches that are still in front.
  for (const path of waiting.toReversed()) {
    await rm(path, { force: true })
  }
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
