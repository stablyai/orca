import type { Dirent } from 'node:fs'
import { readFile, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { MERGE_PENDING_SUFFIX } from '../../../filesystem/merged-directory-link'
import { COPIES_TRASH_DIR, writeFileByStagedRename } from './codex-account-history-cleanup-manifest'
import { readEntries } from './codex-account-history-folder-listing'
import { WRITER_LOCKS } from './codex-thread-writer-locks'

/** Merge folders a shared pass left holding only kept conflicts, so repeat passes skip their walk. */
export const SETTLED_CONFLICTS_FILE = '.orca-history-settled-conflicts.json'
// The store may drop a conflicting name later (a deleted thread), so look again now and then; the
// jitter keeps homes settled in one launch from all walking again in one later launch.
const RECHECK_MS = 7 * 24 * 60 * 60_000
const RECHECK_JITTER_MS = 24 * 60 * 60_000
export const SETTLED_CONFLICTS_MAX_RECHECK_MS = RECHECK_MS + RECHECK_JITTER_MS

type SettledConflicts = { version: 1; storeHome: string; recheckAt: number; folders: string[] }

/** Copies cleanup's own folder: no pass drains it, the next cleanup puts its entries back. */
export function isCopiesTrashFolder(entry: Dirent): boolean {
  return entry.name === COPIES_TRASH_DIR
}

// A kept thread lock decides whether a pass is busy, so it is always probed.
function isSettleableMergeFolder(entry: Dirent): boolean {
  return (
    entry.isDirectory() &&
    entry.name.endsWith(MERGE_PENDING_SUFFIX) &&
    !isCopiesTrashFolder(entry) &&
    entry.name !== `${WRITER_LOCKS}${MERGE_PENDING_SUFFIX}`
  )
}

function isSettledConflicts(value: unknown): value is SettledConflicts {
  return (
    typeof value === 'object' &&
    value !== null &&
    'version' in value &&
    value.version === 1 &&
    'storeHome' in value &&
    typeof value.storeHome === 'string' &&
    'recheckAt' in value &&
    typeof value.recheckAt === 'number' &&
    'folders' in value &&
    Array.isArray(value.folders) &&
    value.folders.every((name) => typeof name === 'string')
  )
}

async function readSettledConflicts(accountHome: string): Promise<SettledConflicts | null> {
  try {
    const parsed: unknown = JSON.parse(
      await readFile(join(accountHome, SETTLED_CONFLICTS_FILE), 'utf8')
    )
    return isSettledConflicts(parsed) ? parsed : null
  } catch (error) {
    if (error instanceof SyntaxError || isDefinitiveAbsence(error)) {
      return null
    }
    throw error
  }
}

/** Whether every merge folder in the home was settled by a recent pass into this store. */
export async function areMergeFoldersSettled(
  accountHome: string,
  storeHome: string,
  mergeFolders: Dirent[],
  now = Date.now()
): Promise<boolean> {
  if (!mergeFolders.every(isSettleableMergeFolder)) {
    return false
  }
  const settled = await readSettledConflicts(accountHome)
  if (!settled || settled.storeHome !== storeHome) {
    return false
  }
  // A recheck further out than any record sets means the clock moved back: look again.
  const remaining = settled.recheckAt - now
  if (remaining <= 0 || remaining > SETTLED_CONFLICTS_MAX_RECHECK_MS) {
    return false
  }
  const known = new Set(settled.folders)
  return mergeFolders.every((entry) => known.has(entry.name))
}

/** Before a pass touches the home: one cut short must not leave movable entries looking settled. */
export async function forgetSettledConflicts(accountHome: string): Promise<void> {
  try {
    await unlink(join(accountHome, SETTLED_CONFLICTS_FILE))
  } catch (error) {
    if (!isDefinitiveAbsence(error)) {
      throw error
    }
  }
}

/** After a fully shared pass: whatever merge folders remain hold only kept conflicts. */
export async function recordSettledConflicts(
  accountHome: string,
  storeHome: string,
  now = Date.now()
): Promise<void> {
  const folders = (await readEntries(accountHome)).filter(isSettleableMergeFolder)
  if (folders.length === 0) {
    return
  }
  const record: SettledConflicts = {
    version: 1,
    storeHome,
    recheckAt: now + RECHECK_MS + Math.floor(Math.random() * RECHECK_JITTER_MS),
    folders: folders.map((entry) => entry.name).sort()
  }
  await writeFileByStagedRename(join(accountHome, SETTLED_CONFLICTS_FILE), JSON.stringify(record))
}
