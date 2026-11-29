import { readFile, stat, utimes } from 'node:fs/promises'
import { join } from 'node:path'
import { durableWriteTempPath, writeFileDurable } from '../../filesystem/durable-file-write'
import { isRecord } from './claude-rotation-keychain'
import { claudeFileLockPath, RotationDirLock } from './claude-rotation-locks'
import { ROTATION_TIMING } from './claude-rotation-policy'

export type RotationFolder = {
  accountId: string
  home: string
  service: string
  /** The folder's `.claude.json`, which names the signed-in account. */
  stateFile: string
}

async function readObject(path: string): Promise<Record<string, unknown> | null> {
  const value: unknown = JSON.parse(await readFile(path, 'utf8'))
  return isRecord(value) ? value : null
}

function isMissing(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT'
}

function failure(error: unknown): string {
  return `error_${error instanceof Error ? error.name : 'unknown'}`
}

/** The file's permission bits; null only when it does not exist. */
async function fileMode(path: string): Promise<number | null> {
  try {
    return (await stat(path)).mode & 0o777
  } catch (error) {
    // Any other error may hide a file whose details still name the old account.
    if (isMissing(error)) {
      return null
    }
    throw error
  }
}

function writeState(path: string, state: Record<string, unknown>, mode: number): Promise<void> {
  return writeFileDurable(durableWriteTempPath(path), path, JSON.stringify(state, null, 2), mode)
}

export async function readOauthAccount(folder: RotationFolder): Promise<Record<string, unknown>> {
  try {
    const account = (await readObject(folder.stateFile))?.oauthAccount
    return isRecord(account) ? account : {}
  } catch {
    return {}
  }
}

/** A folder's `oauthAccount`, undefined without one or without a `.claude.json`. Throws when unparsable. */
export async function oauthAccountForBackup(folder: RotationFolder): Promise<unknown> {
  let text: string
  try {
    text = await readFile(folder.stateFile, 'utf8')
  } catch (error) {
    // Any other read error could hide an `oauthAccount` the backup must keep.
    if (isMissing(error)) {
      return undefined
    }
    throw error
  }
  const value: unknown = JSON.parse(text)
  if (!isRecord(value)) {
    throw new Error('bad_shape')
  }
  return value.oauthAccount
}

/** Whether a result of `setFolderLoginMeta` leaves that folder's details as they should be. */
function folderMetaPlaced(result: string): boolean {
  return result === 'ok' || result === 'skipped_no_file'
}

/**
 * Sets one folder's `oauthAccount` (undefined removes it). A folder without `.claude.json` has
 * no details to fix, so it is left alone; one that cannot be looked at returns an error.
 */
export async function setFolderLoginMeta(
  folder: RotationFolder,
  account: unknown
): Promise<string> {
  let mode: number | null
  try {
    mode = await fileMode(folder.stateFile)
  } catch (error) {
    return failure(error)
  }
  if (mode === null) {
    return 'skipped_no_file'
  }
  const lock = new RotationDirLock([await claudeFileLockPath(folder.stateFile)])
  if (!(await lock.acquire(ROTATION_TIMING.metaLockWaitMs))) {
    return 'busy'
  }
  try {
    const state = await readObject(folder.stateFile)
    if (!state) {
      return 'bad_shape'
    }
    if (account === undefined) {
      delete state.oauthAccount
    } else {
      state.oauthAccount = account
    }
    await writeState(folder.stateFile, state, mode)
    return 'ok'
  } catch (error) {
    return failure(error)
  } finally {
    await lock.release()
  }
}

/**
 * Sets each folder's `oauthAccount` (undefined removes it) so the account details follow the
 * login. Setting values, instead of trading them, makes a repeat after an interruption harmless.
 * Each folder is placed on its own, so one without `.claude.json` does not leave the other's
 * details naming the old account.
 */
export async function setLoginMeta(
  a: RotationFolder,
  b: RotationFolder,
  accountA: unknown,
  accountB: unknown
): Promise<string> {
  const placedA = await setFolderLoginMeta(a, accountA)
  if (!folderMetaPlaced(placedA)) {
    return placedA
  }
  const placedB = await setFolderLoginMeta(b, accountB)
  if (!folderMetaPlaced(placedB)) {
    return placedB
  }
  return placedA === 'ok' || placedB === 'ok' ? 'ok' : 'skipped_no_file'
}

/** Claude re-reads its stored login when `.credentials.json` changes; never create the file. */
export async function nudgeRunningSessions(...folders: RotationFolder[]): Promise<void> {
  const now = new Date()
  for (const folder of folders) {
    try {
      // utimes never creates a missing file.
      await utimes(join(folder.home, '.credentials.json'), now, now)
    } catch {
      // Sessions still pick the new login up on their next read.
    }
  }
}
