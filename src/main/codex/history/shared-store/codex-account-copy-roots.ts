import { type BigIntStats, type Dirent, readdirSync } from 'node:fs'
import { join, relative } from 'node:path'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { MERGE_PENDING_SUFFIX } from '../../../filesystem/merged-directory-link'
import { COPIES_TRASH_DIR, SET_ASIDE_ROLLOUTS_DIR } from './codex-account-history-cleanup-manifest'
import { rolloutTwinPath } from '../rollouts/codex-rollout-compressed-twin'
import { lstatOrNull, removeEmptyFolders } from './codex-account-copy-checks'

// Sync file calls on purpose: this runs on the copies cleanup's own worker thread.

const HISTORY_FOLDERS = ['sessions', 'archived_sessions']
// `sessions.orca-profile-merge`, or `sessions.<ms>.orca-profile-merge` when sharing was toggled.
const MERGE_FOLDER = new RegExp(
  `^(${HISTORY_FOLDERS.join('|')})(?:\\.\\d+)?${MERGE_PENDING_SUFFIX.replaceAll('.', '\\.')}$`
)
const ROLLOUT_FILE = /^rollout-.*\.jsonl(?:\.zst)?$/

function realDirectory(path: string): boolean {
  const stats = lstatOrNull(path)
  // Never a link: a junction or symlink here is not Orca's copy.
  return stats !== null && stats.isDirectory() && !stats.isSymbolicLink()
}

export type CopyRoot = { root: string; storeFolder: string; twinOnly: boolean }

/**
 * Where sharing left the home's own forms of rollouts that ~/.codex already had. With
 * `onUnreadable`, a folder that can't be looked at is reported and left out instead of failing all.
 */
export function listCopyRoots(
  accountHome: string,
  storeHome: string,
  onUnreadable?: (folder: string) => void
): CopyRoot[] {
  const isRoot = (folder: string): boolean => {
    try {
      return realDirectory(folder)
    } catch (error) {
      if (!onUnreadable) {
        throw error
      }
      onUnreadable(folder)
      return false
    }
  }
  const roots: CopyRoot[] = []
  for (const entry of readdirSync(accountHome, { withFileTypes: true })) {
    const match = entry.isDirectory() ? MERGE_FOLDER.exec(entry.name) : null
    if (match) {
      roots.push({
        root: join(accountHome, entry.name),
        storeFolder: join(storeHome, match[1]),
        twinOnly: false
      })
    }
  }
  for (const name of isRoot(join(accountHome, SET_ASIDE_ROLLOUTS_DIR)) ? HISTORY_FOLDERS : []) {
    roots.push({
      root: join(accountHome, SET_ASIDE_ROLLOUTS_DIR, name),
      storeFolder: join(storeHome, name),
      twinOnly: true
    })
  }
  return roots.filter((root) => isRoot(root.root))
}

export type WalkedCopy = { root: CopyRoot; copy: string }
/** `failed`: folders that couldn't be listed and were skipped. `cut`: the deadline stopped it. */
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
  for (const entry of entries) {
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
  for (const root of roots) {
    yield* rolloutFiles(root, root.root, deadline, stop)
  }
}

// The same name in ~/.codex, else its other form (Codex compressed it since).
export function findOriginal(
  root: CopyRoot,
  copy: string
): { path: string; stats: BigIntStats } | null | 'error' {
  const sameName = join(root.storeFolder, relative(root.root, copy))
  const candidates = root.twinOnly
    ? [rolloutTwinPath(sameName)]
    : [sameName, rolloutTwinPath(sameName)]
  for (const path of candidates) {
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

/** Folders the cleanup emptied go, the trash's included; anything else in them stays. */
export function removeEmptiedCopyFolders(accountHome: string, storeHome: string): void {
  for (const root of listCopyRoots(accountHome, storeHome, () => {})) {
    removeEmptyFolders(root.root)
  }
  for (const name of [SET_ASIDE_ROLLOUTS_DIR, COPIES_TRASH_DIR]) {
    if (realDirectory(join(accountHome, name))) {
      removeEmptyFolders(join(accountHome, name))
    }
  }
}
