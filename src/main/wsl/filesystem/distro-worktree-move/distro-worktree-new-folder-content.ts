/** Whether a new folder holds anything Git didn't check out there, so that going back may remove it. */
import { createHash } from 'node:crypto'
import type { Dirent } from 'node:fs'
import { lstat, readdir, readFile, readlink, rm, rmdir, writeFile } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'
import { mapWithConcurrency } from '#shared/concurrency/map-with-concurrency'
import { hasErrorCode } from '#shared/errors/errno-code'
import type { WindowsGitRunner } from '../wsl-drive-project-windows-git'
import { isThere } from './distro-worktree-move-check'

const MAX_READS = 16

/** A new folder as it was before any check: only this, and only while unchanged, is ever deleted. */
export type NewFolderContent = {
  files: { entry: Dirent; path: string; state: string }[]
  /** Deepest first, with the folder itself last. */
  folders: string[]
}

export async function readNewFolder(
  folder: string,
  onProgress?: () => void
): Promise<NewFolderContent> {
  const entries = await readdir(folder, { recursive: true, withFileTypes: true }).catch(
    (error: unknown) => {
      if (hasErrorCode(error, 'ENOENT')) {
        return null
      }
      throw error
    }
  )
  if (!entries) {
    return { files: [], folders: [] }
  }
  const found = entries.map((entry) => ({ entry, path: join(entry.parentPath, entry.name) }))
  const files = await mapWithConcurrency(
    found.filter(({ entry }) => !entry.isDirectory()),
    MAX_READS,
    async (file) => {
      onProgress?.()
      return { ...file, state: await stateOf(file.path) }
    }
  )
  return {
    files: files.flatMap(({ state, ...file }) => (state === null ? [] : [{ ...file, state }])),
    folders: [
      ...found.filter(({ entry }) => entry.isDirectory()).map(({ path }) => path),
      folder
    ].toSorted((a, b) => b.length - a.length)
  }
}

/** Changes with every save; null when nothing is there. */
async function stateOf(path: string): Promise<string | null> {
  try {
    const { mode, size, mtimeNs } = await lstat(path, { bigint: true })
    return `${mode}:${size}:${mtimeNs}`
  } catch (error) {
    if (hasErrorCode(error, 'ENOENT')) {
      return null
    }
    throw error
  }
}

/**
 * `readFiles`: also compare every file with its commit, for a checkout that never got an index.
 * A file cut off halfway counts as somebody's: it is kept rather than deleted by mistake.
 */
export async function holdsOnlyCommittedFiles(
  git: WindowsGitRunner,
  folder: { repoPath: string; commit: string; targetPath: string },
  content: NewFolderContent,
  { readFiles, onProgress }: { readFiles: boolean; onProgress?: () => void }
): Promise<boolean> {
  const { repoPath, commit, targetPath } = folder
  const files = content.files.filter(({ path }) => path !== join(targetPath, '.git'))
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

/**
 * Removes the checked `content`; false when the folder stays, because something was saved there
 * since. File by file, so a startup can tell a large folder from a hang. Safe to repeat.
 */
export async function removeNewFolder(
  folder: string,
  content: NewFolderContent,
  onProgress?: () => void
): Promise<boolean> {
  if (!isSameContent(content, await readNewFolder(folder, onProgress))) {
    return false
  }
  // First, so that a removal cut off here is known as one at the next start.
  const linkPath = join(folder, '.git')
  const files = content.files.toSorted(
    (a, b) => Number(b.path === linkPath) - Number(a.path === linkPath)
  )
  const link = files[0]?.path === linkPath ? await readFile(linkPath) : null
  for (const { path, state } of files) {
    onProgress?.()
    if ((await stateOf(path)) === state) {
      // A link to a folder is a file here: only the link goes.
      await rm(path, { recursive: true, force: true, maxRetries: 3 })
    }
  }
  for (const path of content.folders) {
    onProgress?.()
    await removeEmptyFolder(path)
  }
  if (!(await isThere(folder))) {
    return true
  }
  if (link) {
    // It stays a worktree, so Git can show and restore what else was in it.
    await writeFile(linkPath, link, { flag: 'wx' }).catch((error: unknown) => {
      if (!hasErrorCode(error, 'EEXIST')) {
        throw error
      }
    })
  }
  return false
}

function isSameContent(before: NewFolderContent, now: NewFolderContent): boolean {
  const states = new Map(before.files.map(({ path, state }) => [path, state]))
  return (
    now.files.length === before.files.length &&
    now.files.every(({ path, state }) => states.get(path) === state)
  )
}

async function removeEmptyFolder(folder: string): Promise<void> {
  try {
    await rmdir(folder)
  } catch (error) {
    if (hasErrorCode(error, 'ENOENT')) {
      return
    }
    // Some other failure, such as a folder in use, is for the next start.
    if ((await readdir(folder)).length === 0) {
      throw error
    }
  }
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
