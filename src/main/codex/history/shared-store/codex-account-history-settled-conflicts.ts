import { randomUUID } from 'node:crypto'
import type { Dirent } from 'node:fs'
import { readFile, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { renameFileWithWindowsRetryAsync } from '../../../../shared/file-write/windows-retry-file-operations'
import { MERGE_PENDING_SUFFIX } from '../../../filesystem/merged-directory-link'
import { readEntries } from './codex-account-history-folder-listing'
import { WRITER_LOCKS } from './codex-thread-writer-locks'

/** Merge folders a shared pass left holding only kept conflicts, so repeat passes skip their walk. */
export const SETTLED_CONFLICTS_FILE = '.orca-history-settled-conflicts.json'
// The store may drop a conflicting name later (a deleted thread); look again about once a day.
export const SETTLED_CONFLICTS_RECHECK_MS = 24 * 60 * 60_000

type SettledConflicts = { version: 1; storeHome: string; settledAt: number; folders: string[] }

// A kept thread lock decides whether a pass is busy, so it is always probed.
function isSettleableMergeFolder(entry: Dirent): boolean {
  return (
    entry.isDirectory() &&
    entry.name.endsWith(MERGE_PENDING_SUFFIX) &&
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
    'settledAt' in value &&
    typeof value.settledAt === 'number' &&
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
  const age = now - settled.settledAt
  if (age < 0 || age >= SETTLED_CONFLICTS_RECHECK_MS) {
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
    settledAt: now,
    folders: folders.map((entry) => entry.name).sort()
  }
  const target = join(accountHome, SETTLED_CONFLICTS_FILE)
  const staged = `${target}.${randomUUID()}.tmp`
  await writeFile(staged, JSON.stringify(record))
  try {
    await renameFileWithWindowsRetryAsync(staged, target)
  } catch (error) {
    await unlink(staged).catch(() => {})
    throw error
  }
}
