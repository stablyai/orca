import { constants as fsConstants, type Stats } from 'node:fs'
import { lstat, open, readdir, readlink, symlink } from 'node:fs/promises'
import { join } from 'node:path'
import { openPinnedSubdirectory } from '../../../filesystem/pinned-subdirectory'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { CARRY_SYMLINKED_ANCESTOR_CODE } from '../../../../shared/git/working-tree-carry/working-tree-change-carry'

// Why: git reports paths with '/', so split before joining with the host separator.
function resolveEntryPath(root: string, relativePath: string): string {
  const segments = relativePath.split('/')
  if (
    segments.some(
      (segment) =>
        segment === '' ||
        segment === '.' ||
        segment === '..' ||
        segment.toLowerCase() === '.git' ||
        (process.platform === 'win32' && /[\\:]/.test(segment))
    )
  ) {
    throw new Error('Invalid carried path')
  }
  return join(root, ...segments)
}

// A symlinked parent could route a write outside the worktree.
export async function findNodeSymlinkedAncestor(
  root: string,
  relativePath: string
): Promise<string | null> {
  resolveEntryPath(root, relativePath)
  let current = root
  if ((await lstat(current)).isSymbolicLink()) {
    return current
  }
  for (const segment of relativePath.split('/').slice(0, -1)) {
    current = join(current, segment)
    try {
      if ((await lstat(current)).isSymbolicLink()) {
        return current
      }
    } catch (error) {
      if (isDefinitiveAbsence(error)) {
        return null
      }
      throw error
    }
  }
  return null
}

async function assertNoSymlinkedAncestor(root: string, relativePath: string): Promise<void> {
  const ancestor = await findNodeSymlinkedAncestor(root, relativePath)
  if (ancestor !== null) {
    throw Object.assign(
      new Error(`Refusing to follow symlinked directory ${ancestor} for ${relativePath}`),
      { code: CARRY_SYMLINKED_ANCESTOR_CODE }
    )
  }
}

export async function sumNodeEntrySizes(
  root: string,
  relativePaths: readonly string[]
): Promise<number> {
  let total = 0
  for (const relativePath of relativePaths) {
    await assertNoSymlinkedAncestor(root, relativePath)
    total += (await lstatIfPresent(resolveEntryPath(root, relativePath)))?.size ?? 0
  }
  return total
}

export async function copyNodeWorkingTreeEntry(
  fromRoot: string,
  toRoot: string,
  relativePath: string,
  maxBytes: number
): Promise<number | null> {
  await assertNoSymlinkedAncestor(fromRoot, relativePath)
  await assertNoSymlinkedAncestor(toRoot, relativePath)
  if (!(await lstatIfPresent(resolveEntryPath(fromRoot, relativePath)))) {
    return null
  }
  const segments = relativePath.split('/')
  const leaf = segments.pop()
  if (!leaf) {
    throw new Error('Invalid carried path')
  }
  const source = await openPinnedSubdirectory(fromRoot, segments, {
    create: false,
    pinOnMac: true
  })
  if (!source) {
    throw new Error('The source directory moved during the copy.')
  }
  try {
    const destination = await openPinnedSubdirectory(toRoot, segments, {
      create: true,
      mode: 0o777,
      pinOnMac: true
    })
    if (!destination) {
      throw new Error('The destination directory moved during the copy.')
    }
    try {
      return await copyPinnedEntry(source, destination, leaf, maxBytes)
    } catch (error) {
      // The user sees this message, and a pinned path means nothing to them.
      if (error instanceof Error) {
        error.message = error.message
          .replaceAll(source.dirPath, join(fromRoot, ...segments))
          .replaceAll(destination.dirPath, join(toRoot, ...segments))
      }
      throw error
    } finally {
      await destination.close()
    }
  } finally {
    await source.close()
  }
}

type PinnedDirectory = NonNullable<Awaited<ReturnType<typeof openPinnedSubdirectory>>>

async function copyPinnedEntry(
  sourceDirectory: PinnedDirectory,
  destinationDirectory: PinnedDirectory,
  leaf: string,
  maxBytes: number
): Promise<number> {
  const from = join(sourceDirectory.dirPath, leaf)
  const to = join(destinationDirectory.dirPath, leaf)
  const stats = await lstat(from)
  if (stats.isSymbolicLink()) {
    const linkTarget = await readlink(from)
    await sourceDirectory.assertStillContained()
    await assertEntryIdentity(from, stats)
    await destinationDirectory.assertStillContained()
    await symlink(linkTarget, to)
    await destinationDirectory.assertStillContained()
    return stats.size
  }
  if (!stats.isFile() || stats.size > maxBytes) {
    throw new Error('The source file is unavailable or exceeds the size limit.')
  }
  const noFollow = fsConstants.O_NOFOLLOW ?? 0
  const source = await open(from, fsConstants.O_RDONLY | (fsConstants.O_NONBLOCK ?? 0) | noFollow)
  try {
    const opened = await source.stat()
    if (!opened.isFile() || opened.size !== stats.size || !sameEntry(opened, stats)) {
      throw new Error('The source file changed during the copy.')
    }
    await sourceDirectory.assertStillContained()
    await assertEntryIdentity(from, opened)
    await destinationDirectory.assertStillContained()
    const destination = await open(
      to,
      fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | noFollow,
      stats.mode
    )
    try {
      // Verify the opened destination before writing data or changing permissions.
      await destinationDirectory.assertStillContained()
      await assertEntryIdentity(to, await destination.stat())
      const buffer = Buffer.allocUnsafe(Math.min(opened.size, 64 * 1024))
      for (let offset = 0; offset < opened.size;) {
        const { bytesRead } = await source.read(
          buffer,
          0,
          Math.min(buffer.length, opened.size - offset),
          offset
        )
        if (bytesRead === 0) {
          throw new Error('The source file shrank during the copy.')
        }
        await destination.writeFile(buffer.subarray(0, bytesRead))
        offset += bytesRead
      }
      await destination.chmod(stats.mode)
      return opened.size
    } finally {
      await destination.close()
    }
  } finally {
    await source.close()
  }
}

function sameEntry(first: Stats, second: Stats): boolean {
  return first.dev === second.dev && first.ino === second.ino
}

async function assertEntryIdentity(path: string, expected: Stats): Promise<void> {
  if (!sameEntry(await lstat(path), expected)) {
    throw new Error('A file moved during the copy.')
  }
}

async function lstatIfPresent(path: string): Promise<Stats | null> {
  return lstat(path).catch((error: unknown) => {
    if (isDefinitiveAbsence(error)) {
      return null
    }
    throw error
  })
}

export async function isNodeWorkingTreePathOccupied(
  root: string,
  relativePath: string,
  removedPaths: ReadonlySet<string>
): Promise<boolean> {
  await assertNoSymlinkedAncestor(root, relativePath)
  const entry = await lstatIfPresent(resolveEntryPath(root, relativePath))
  if (!entry) {
    return false
  }
  if (entry.isDirectory()) {
    return holdsKeptFile(root, relativePath, removedPaths)
  }
  // A case-insensitive disk answers to the new name with the file a case-only rename removes.
  const folded = relativePath.toLowerCase()
  for (const removed of removedPaths) {
    if (removed.toLowerCase() === folded) {
      const previous = await lstatIfPresent(resolveEntryPath(root, removed))
      if (previous && sameEntry(previous, entry)) {
        return false
      }
    }
  }
  return true
}

async function holdsKeptFile(
  root: string,
  folder: string,
  removedPaths: ReadonlySet<string>
): Promise<boolean> {
  const children = await readdir(resolveEntryPath(root, folder), { withFileTypes: true })
  // Git does not track an empty folder, so it leaves one in place.
  if (children.length === 0) {
    return true
  }
  for (const child of children) {
    const childPath = `${folder}/${child.name}`
    if (
      child.isDirectory()
        ? await holdsKeptFile(root, childPath, removedPaths)
        : !removedPaths.has(childPath)
    ) {
      return true
    }
  }
  return false
}

export async function isNodeStandaloneRepository(
  root: string,
  relativePath: string
): Promise<boolean> {
  const folder = resolveEntryPath(root, relativePath.replace(/\/$/, ''))
  return (await lstatIfPresent(join(folder, '.git')))?.isDirectory() === true
}
