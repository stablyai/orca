import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import {
  ARCHIVED_WORKTREE_CHATS_SCHEMA_VERSION,
  parseArchivedWorktreeChatStoreSnapshot,
  serializeArchivedWorktreeChatStoreSnapshot
} from '../../shared/archived-worktree-chats/archived-worktree-chat-serialization'
import type {
  ArchivedWorktreeChatEntry,
  ArchivedWorktreeChatStoreSnapshot
} from '../../shared/archived-worktree-chats/archived-worktree-chat-types'

export const ARCHIVED_WORKTREE_CHATS_FILENAME = 'archived-worktree-chats.json'

export function getArchivedWorktreeChatsFilePath(userDataDir: string): string {
  return join(userDataDir, ARCHIVED_WORKTREE_CHATS_FILENAME)
}

export async function loadArchivedWorktreeChatsFromDisk(
  filePath: string
): Promise<ArchivedWorktreeChatStoreSnapshot> {
  try {
    const raw = await readFile(filePath, 'utf8')
    const parsed: unknown = JSON.parse(raw)
    return parseArchivedWorktreeChatStoreSnapshot(parsed)
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') {
      return { version: ARCHIVED_WORKTREE_CHATS_SCHEMA_VERSION, entries: [] }
    }
    console.warn('[archived-worktree-chats] failed to read archive file, returning empty:', error)
    return { version: ARCHIVED_WORKTREE_CHATS_SCHEMA_VERSION, entries: [] }
  }
}

export async function saveArchivedWorktreeChatsToDisk(
  filePath: string,
  entries: readonly ArchivedWorktreeChatEntry[]
): Promise<ArchivedWorktreeChatStoreSnapshot> {
  const snapshot = serializeArchivedWorktreeChatStoreSnapshot(entries)
  const payload = `${JSON.stringify(snapshot, null, 2)}\n`
  await mkdir(dirname(filePath), { recursive: true })
  const tempPath = `${filePath}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`
  try {
    await writeFile(tempPath, payload, 'utf8')
    await rename(tempPath, filePath)
  } catch (error) {
    await unlink(tempPath).catch(() => undefined)
    // Windows rename over an open/locked file can fail with EPERM/EACCES; fall back to direct write.
    if (
      process.platform === 'win32' &&
      error &&
      typeof error === 'object' &&
      'code' in error &&
      (error.code === 'EPERM' || error.code === 'EACCES')
    ) {
      await writeFile(filePath, payload, 'utf8')
      return snapshot
    }
    throw error
  }
  return snapshot
}
