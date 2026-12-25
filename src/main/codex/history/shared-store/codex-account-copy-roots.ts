import { type BigIntStats, type Dirent, readdirSync, rmdirSync } from 'node:fs'
import { join, relative } from 'node:path'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { MERGE_PENDING_SUFFIX } from '../../../filesystem/merged-directory-link'
import { COPIES_TRASH_DIR } from './codex-account-history-cleanup-manifest'
import { rolloutTwinPath } from '../rollouts/codex-rollout-compressed-twin'
import {
  hasNoLinkBelowHome,
  isInsideHome,
  lstatOrNull,
  removeEmptyFolders
} from './codex-account-copy-checks'

// Sync file calls on purpose: this runs on the copies cleanup's own worker thread.

// `sessions.orca-profile-merge`, or `sessions.<ms>.orca-profile-merge` when sharing was toggled.
const MERGE_FOLDER = new RegExp(
  `^(sessions|archived_sessions)(?:\\.\\d+)?${MERGE_PENDING_SUFFIX.replaceAll('.', '\\.')}$`
)
const ROLLOUT_FILE = /^rollout-.*\.jsonl(?:\.zst)?$/

function realDirectory(path: string): boolean {
  const stats = lstatOrNull(path)
  // Never a link: a junction or symlink here is not Orca's copy.
  return stats !== null && stats.isDirectory() && !stats.isSymbolicLink()
}

export type CopyRoot = { root: string; storeFolder: string }

/**
 * Where sharing left the home's own copies of rollouts that ~/.codex already had. A folder that
 * can't be looked at is reported through `onUnreadable` and left out.
 */
export function listCopyRoots(
  accountHome: string,
  storeHome: string,
  onUnreadable: (folder: string) => void
): CopyRoot[] {
  const roots: CopyRoot[] = []
  for (const entry of readdirSync(accountHome, { withFileTypes: true })) {
    const match = entry.isDirectory() ? MERGE_FOLDER.exec(entry.name) : null
    if (!match) {
      continue
    }
    const root = join(accountHome, entry.name)
    try {
      if (realDirectory(root)) {
        roots.push({ root, storeFolder: join(storeHome, match[1]) })
      }
    } catch {
      onUnreadable(root)
    }
  }
  return roots
}

/** The copy root holding a home-relative copy name; null unless it's a merge folder's. */
export function copyRootFor(accountHome: string, storeHome: string, name: string): CopyRoot | null {
  const top = name.split('/')[0]
  const match = MERGE_FOLDER.exec(top)
  return match ? { root: join(accountHome, top), storeFolder: join(storeHome, match[1]) } : null
}

export type WalkedCopy = { root: CopyRoot; copy: string }
/** `failed`: folders that couldn't be listed and were skipped. `cut`: stopped before the end. */
export type WalkStop = { failed: number; cut: boolean }

function* rolloutFiles(
  root: CopyRoot,
  folder: string,
  deadline: number,
  stop: WalkStop
): Generator<WalkedCopy> {
  if (Date.now() > deadline) {
    stop.cut = true
    return
  }
  let entries: Dirent[]
  try {
    entries = readdirSync(folder, { withFileTypes: true })
  } catch (error) {
    if (!isDefinitiveAbsence(error)) {
      stop.failed += 1
    }
    return
  }
  // From a random place in each folder, wrapping: a walk the budget stops early still reaches
  // every copy over a few launches, with no cursor saved.
  const start = Math.floor(Math.random() * entries.length)
  for (const entry of [...entries.slice(start), ...entries.slice(0, start)]) {
    if (stop.cut) {
      return
    }
    const path = join(folder, entry.name)
    if (entry.isDirectory()) {
      yield* rolloutFiles(root, path, deadline, stop)
    } else if (entry.isFile() && ROLLOUT_FILE.test(entry.name)) {
      yield { root, copy: path }
    }
  }
}

/** The home's copies, until `deadline`; a folder that can't be listed is skipped. */
export function* walkCopies(
  accountHome: string,
  storeHome: string,
  deadline: number,
  stop: WalkStop
): Generator<WalkedCopy> {
  let roots: CopyRoot[]
  try {
    roots = listCopyRoots(accountHome, storeHome, () => {
      stop.failed += 1
    })
  } catch {
    stop.failed += 1
    return
  }
  const start = Math.floor(Math.random() * roots.length)
  for (const root of [...roots.slice(start), ...roots.slice(0, start)]) {
    yield* rolloutFiles(root, root.root, deadline, stop)
  }
}

// The same name in ~/.codex, else its other form (Codex compressed it since).
export function findOriginal(
  root: CopyRoot,
  copy: string
): { path: string; stats: BigIntStats } | null | 'error' {
  const sameName = join(root.storeFolder, relative(root.root, copy))
  for (const path of [sameName, rolloutTwinPath(sameName)]) {
    const stats = lstatOrNull(path)
    if (stats?.isFile()) {
      return { path, stats }
    }
    if (stats) {
      return 'error'
    }
  }
  return null
}

/**
 * Each touched folder and its parents go while empty, up to (not including) the home, then the
 * trash if empty; untouched folders are never listed.
 */
export function removeEmptiedCopyFolders(accountHome: string, folders: string[]): void {
  for (const folder of folders) {
    const parts = folder.split('/').filter((part) => part !== '' && part !== '..')
    for (let depth = parts.length; depth > 0; depth -= 1) {
      const path = join(accountHome, ...parts.slice(0, depth))
      try {
        // A folder swapped for a link since the move would send the removal outside the home.
        if (!hasNoLinkBelowHome(accountHome, path) || !isInsideHome(accountHome, path)) {
          break
        }
        rmdirSync(path)
      } catch {
        // Not empty, or held: it and its parents stay.
        break
      }
    }
  }
  if (realDirectory(join(accountHome, COPIES_TRASH_DIR))) {
    removeEmptyFolders(join(accountHome, COPIES_TRASH_DIR))
  }
}
