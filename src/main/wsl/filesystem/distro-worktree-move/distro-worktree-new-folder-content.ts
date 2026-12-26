/** Whether a new folder holds anything Git didn't check out there, so that going back may remove it. */
import { createHash } from 'node:crypto'
import type { Dirent } from 'node:fs'
import { readdir, readFile, readlink, rm, rmdir } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'
import { mapWithConcurrency } from '../../../../shared/concurrency/map-with-concurrency'
import { hasErrorCode } from '../../../../shared/errors/errno-code'
import type { WindowsGitRunner } from '../wsl-drive-project-windows-git'

const MAX_READS = 16

/**
 * `readFiles`: also compare every file with its commit, for a checkout that never got an index.
 * A file cut off halfway counts as somebody's: it is kept rather than deleted by mistake.
 */
export async function holdsOnlyCommittedFiles(
  git: WindowsGitRunner,
  folder: { repoPath: string; commit: string; targetPath: string },
  { readFiles, onProgress }: { readFiles: boolean; onProgress?: () => void }
): Promise<boolean> {
  const { repoPath, commit, targetPath } = folder
  const entries = await readdir(targetPath, { recursive: true, withFileTypes: true }).catch(
    (error: unknown) => {
      if (hasErrorCode(error, 'ENOENT')) {
        return []
      }
      throw error
    }
  )
  const files = entries
    .filter((entry) => !entry.isDirectory())
    .map((entry) => ({ entry, path: join(entry.parentPath, entry.name) }))
    .filter(({ path }) => path !== join(targetPath, '.git'))
  if (files.length === 0) {
    return true
  }
  const committed = await readCommittedBlobs(git, repoPath, commit)
  const blobOf = (path: string): string | undefined =>
    committed.get(relative(targetPath, path).replaceAll(sep, '/'))
  if (!files.every(({ path }) => blobOf(path))) {
    return false
  }
  if (!readFiles) {
    return true
  }
  const same = await mapWithConcurrency(files, MAX_READS, async ({ entry, path }) => {
    onProgress?.()
    return isBlob(entry, path, blobOf(path) ?? '').catch(() => false)
  })
  return same.every(Boolean)
}

/** File by file, so a startup can tell a large folder from a hang. Safe to repeat. */
export async function removeNewFolder(folder: string, onProgress?: () => void): Promise<void> {
  const entries = await readdir(folder, { withFileTypes: true }).catch((error: unknown) => {
    if (hasErrorCode(error, 'ENOENT')) {
      return null
    }
    throw error
  })
  if (!entries) {
    return
  }
  for (const entry of entries) {
    onProgress?.()
    const path = join(folder, entry.name)
    // A link to a folder is a file here: only the link goes.
    await (entry.isDirectory()
      ? removeNewFolder(path, onProgress)
      : rm(path, { recursive: true, force: true, maxRetries: 3 }))
  }
  await rmdir(folder)
}

/** Each committed file's object id by its path. */
async function readCommittedBlobs(
  git: WindowsGitRunner,
  repoPath: string,
  commit: string
): Promise<Map<string, string>> {
  const rows = (await git(['ls-tree', '-r', '-z', '--full-tree', commit], repoPath)).split('\0')
  return new Map(
    rows.filter(Boolean).map((row) => {
      const tab = row.indexOf('\t')
      return [row.slice(tab + 1), row.slice(0, tab).split(' ')[2] ?? '']
    })
  )
}

async function isBlob(entry: Dirent, path: string, id: string): Promise<boolean> {
  const content = entry.isSymbolicLink() ? Buffer.from(await readlink(path)) : await readFile(path)
  // Git for Windows may have written CRLF for a committed LF.
  const asCommitted = Buffer.from(content.toString('latin1').replaceAll('\r\n', '\n'), 'latin1')
  return [content, asCommitted].some((bytes) => blobId(bytes, id.length) === id)
}

const blobId = (bytes: Buffer, length: number): string =>
  createHash(length === 64 ? 'sha256' : 'sha1')
    .update(`blob ${bytes.length}\0`)
    .update(bytes)
    .digest('hex')
