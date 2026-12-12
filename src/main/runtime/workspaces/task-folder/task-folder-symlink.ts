import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { isDescendantOrEqualExact } from '../../../filesystem/local-file-io/filesystem-path-containment'

export type TaskFolderRootIdentity = {
  rootPath: string
  canonicalRoot: string
  dev: number
  ino: number
}

/** Pure non-blocking containment check for already-canonicalized paths, handling Windows case-differing equal roots (excluding case-sensitive WSL paths). */
export function isCanonicalPathContained(targetPath: string, basePath: string): boolean {
  if (isDescendantOrEqualExact(targetPath, basePath)) {
    return true
  }
  return (
    process.platform === 'win32' &&
    !basePath.toLowerCase().startsWith('\\\\wsl') &&
    path.relative(basePath, targetPath) === ''
  )
}

/** Links a loose top-level anchor entry into a TaskFolder root; unprivileged Windows falls back to an NTFS hardlink for files (#60833). */
export async function linkTaskFolderRootEntry(
  sourcePath: string,
  targetPath: string,
  isDir: boolean
): Promise<void> {
  const symlinkType =
    process.platform === 'win32' ? (isDir ? 'junction' : 'file') : isDir ? 'dir' : 'file'
  try {
    await fs.symlink(sourcePath, targetPath, symlinkType)
  } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined
    if (process.platform !== 'win32' || isDir || (code !== 'EPERM' && code !== 'EACCES')) {
      throw error
    }
    const sourceStat = await fs.stat(sourcePath)
    if (!sourceStat.isFile()) {
      throw error
    }
    await fs.link(sourcePath, targetPath)
  }
}

/** Removes a POSIX symlink or Windows file symlink/directory junction without touching its target. */
export async function removeSymlinkOrJunction(targetPath: string): Promise<void> {
  try {
    await fs.unlink(targetPath)
  } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined
    if (code === 'EPERM' || code === 'EISDIR') {
      await fs.rmdir(targetPath)
      return
    }
    throw error
  }
}

/** Verifies `taskFolderRoot` is an existing real directory (never a symlink) and returns its dev/ino identity. */
export async function assertRealTaskFolderRoot(
  taskFolderRoot: string
): Promise<TaskFolderRootIdentity | null> {
  const resolved = path.resolve(taskFolderRoot)
  if (path.parse(resolved).root === resolved || resolved === path.resolve(os.homedir())) {
    throw new Error(`Refusing to clean up dangerous TaskFolder root path: ${taskFolderRoot}`)
  }
  const rootStat = await fs.lstat(taskFolderRoot).catch(() => null)
  if (!rootStat) {
    return null
  }
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    throw new Error(
      `Refusing to clean up TaskFolder root because it is not a real directory: ${taskFolderRoot}`
    )
  }
  const canonicalRoot = await fs.realpath(taskFolderRoot)
  return {
    rootPath: resolved,
    canonicalRoot,
    dev: rootStat.dev,
    ino: rootStat.ino
  }
}

/** Re-verifies `taskFolderRoot` has not been swapped since `identity` was captured. */
export async function verifyTaskFolderRootIdentity(
  identity: TaskFolderRootIdentity
): Promise<boolean> {
  const stat = await fs.lstat(identity.rootPath).catch(() => null)
  if (!stat) {
    return false
  }
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new Error(
      `Refusing to clean up TaskFolder root because it changed to a non-directory: ${identity.rootPath}`
    )
  }
  if (identity.ino !== 0 && (stat.dev !== identity.dev || stat.ino !== identity.ino)) {
    throw new Error(
      `Refusing to clean up TaskFolder root because its directory identity changed: ${identity.rootPath}`
    )
  }
  const canonicalNow = await fs.realpath(identity.rootPath)
  if (canonicalNow !== identity.canonicalRoot) {
    throw new Error(
      `Refusing to clean up TaskFolder root because its canonical path changed: ${identity.rootPath}`
    )
  }
  return true
}

/** Checks that every path segment strictly between `identity.rootPath` and `targetPath` is a real directory inside `identity`. */
export async function assertPathContainedWithoutIntermediateSymlinks(
  identity: TaskFolderRootIdentity,
  targetPath: string
): Promise<boolean> {
  const resolvedTarget = path.resolve(targetPath)
  if (!isCanonicalPathContained(resolvedTarget, identity.rootPath)) {
    return false
  }
  const rel = path.relative(identity.rootPath, resolvedTarget)
  if (!rel || rel === '.') {
    return true
  }
  const segments = rel.split(path.sep).filter(Boolean)
  let current = identity.rootPath
  // Check intermediate parent directories (excluding the leaf itself, which may be a symlink for folder members).
  for (let i = 0; i < segments.length - 1; i += 1) {
    current = path.join(current, segments[i]!)
    const stat = await fs.lstat(current).catch(() => null)
    if (!stat) {
      return false
    }
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      return false
    }
  }
  const parentCanonical = await fs.realpath(path.dirname(resolvedTarget)).catch(() => null)
  return (
    parentCanonical !== null && isCanonicalPathContained(parentCanonical, identity.canonicalRoot)
  )
}

/** Verifies a git member checkout exists as a real non-symlink directory inside `identity`. Returns false if absent. */
export async function verifyGitMemberCheckoutDir(
  identity: TaskFolderRootIdentity | null,
  checkoutPath: string,
  displayName: string
): Promise<boolean> {
  const checkoutStat = await fs.lstat(checkoutPath).catch(() => null)
  if (!checkoutStat) {
    return false
  }
  if (
    checkoutStat.isSymbolicLink() ||
    !checkoutStat.isDirectory() ||
    (identity && !(await assertPathContainedWithoutIntermediateSymlinks(identity, checkoutPath)))
  ) {
    throw new Error(
      `Refusing to remove companion "${displayName}" because its checkout path is not a real directory inside the TaskFolder`
    )
  }
  return true
}

/** Reads a manifest only if it is a real regular file (never a symlink). */
export async function readRealManifestFile(manifestPath: string): Promise<string | null> {
  const stat = await fs.lstat(manifestPath).catch(() => null)
  if (!stat || stat.isSymbolicLink() || !stat.isFile()) {
    return null
  }
  return fs.readFile(manifestPath, 'utf8').catch(() => null)
}

/** Parses pending member IDs and linked root entries from a real (non-symlink) manifest file. */
export async function readPendingManifestState(manifestPath: string): Promise<{
  pendingIds: Set<string>
  cleanupPending: boolean
  linkedRootEntries: string[]
} | null> {
  try {
    const raw = await readRealManifestFile(manifestPath)
    if (!raw) {
      return null
    }
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return null
    }
    const membersVal = 'members' in parsed ? parsed.members : undefined
    if (!Array.isArray(membersVal)) {
      return null
    }
    const ids = new Set<string>()
    for (const entry of membersVal) {
      if (
        entry &&
        typeof entry === 'object' &&
        'memberId' in entry &&
        typeof entry.memberId === 'string'
      ) {
        ids.add(entry.memberId)
      }
    }
    const cleanupPending = 'cleanupPending' in parsed && parsed.cleanupPending === true
    const rawLinked =
      'linkedRootEntries' in parsed && Array.isArray(parsed.linkedRootEntries)
        ? parsed.linkedRootEntries.filter((entry): entry is string => typeof entry === 'string')
        : []
    return { pendingIds: ids, cleanupPending, linkedRootEntries: rawLinked }
  } catch {
    return null
  }
}

/** Writes a manifest only if the existing file is a real regular file (never a symlink) and root identity holds. */
export async function writeRealManifestFile(
  identity: TaskFolderRootIdentity,
  manifestPath: string,
  content: string
): Promise<void> {
  if (!(await verifyTaskFolderRootIdentity(identity))) {
    return
  }
  const stat = await fs.lstat(manifestPath).catch(() => null)
  if (stat && (stat.isSymbolicLink() || !stat.isFile())) {
    return
  }
  await fs.writeFile(manifestPath, content, 'utf8')
}

/** Rewrites a real manifest with the members still pending removal so a retry revisits only those. */
export async function markManifestCleanupPending(
  identity: TaskFolderRootIdentity,
  manifestPath: string,
  members: readonly unknown[]
): Promise<void> {
  const raw = await readRealManifestFile(manifestPath)
  if (!raw) {
    return
  }
  try {
    const parsed: unknown = JSON.parse(raw)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const updated = { ...parsed, members, cleanupPending: true, updatedAt: Date.now() }
      await writeRealManifestFile(identity, manifestPath, `${JSON.stringify(updated, null, 2)}\n`)
    }
  } catch {
    // Keep existing manifest intact on write failure.
  }
}

/** Unlinks loose top-level symlinks and removes empty real intermediate directories inside `identity`. */
export async function cleanupLinkedRootEntriesAndEmptyParents(
  identity: TaskFolderRootIdentity | null,
  taskFolderRoot: string,
  linkedRootEntries: readonly string[],
  memberCheckoutPaths: readonly string[]
): Promise<void> {
  if (!identity || !(await verifyTaskFolderRootIdentity(identity))) {
    return
  }
  for (const entryName of linkedRootEntries) {
    if (
      !entryName ||
      entryName === '.' ||
      entryName === '..' ||
      entryName.includes('/') ||
      entryName.includes('\\')
    ) {
      continue
    }
    const candidate = path.join(taskFolderRoot, entryName)
    const stat = await fs.lstat(candidate).catch(() => null)
    // On Windows only unlink regular files that are still hardlinked elsewhere (nlink > 1), never a sole copy or user replacement.
    if (
      stat?.isSymbolicLink() ||
      (process.platform === 'win32' && stat?.isFile() && stat.nlink > 1)
    ) {
      await removeSymlinkOrJunction(candidate).catch(() => undefined)
    }
  }

  const normalizedRoot = identity.rootPath
  for (const checkoutPath of memberCheckoutPaths) {
    let dir = path.dirname(path.resolve(checkoutPath))
    while (
      isCanonicalPathContained(dir, normalizedRoot) &&
      path.relative(normalizedRoot, dir) !== ''
    ) {
      if (!(await assertPathContainedWithoutIntermediateSymlinks(identity, dir))) {
        break
      }
      const stat = await fs.lstat(dir).catch(() => null)
      if (!stat || stat.isSymbolicLink() || !stat.isDirectory()) {
        break
      }
      await fs.rmdir(dir).catch(() => undefined)
      const parent = path.dirname(dir)
      if (parent === dir) {
        break
      }
      dir = parent
    }
  }
}

/** Safely removes `<taskFolderRoot>/.orca` (only if a real directory, never following symlinks), manifest, and empty root. */
export async function finalizeTaskFolderRootRemoval(
  identity: TaskFolderRootIdentity | null,
  taskFolderRoot: string,
  manifestPath: string
): Promise<void> {
  if (!identity || !(await verifyTaskFolderRootIdentity(identity))) {
    return
  }
  const orcaDir = path.join(taskFolderRoot, '.orca')
  const orcaDirStat = await fs.lstat(orcaDir).catch(() => null)
  if (orcaDirStat && !orcaDirStat.isSymbolicLink() && orcaDirStat.isDirectory()) {
    await fs.rm(orcaDir, { recursive: true, force: true }).catch(() => undefined)
  }
  const manifestStat = await fs.lstat(manifestPath).catch(() => null)
  if (manifestStat && !manifestStat.isSymbolicLink() && manifestStat.isFile()) {
    await fs.rm(manifestPath, { force: true }).catch(() => undefined)
  }
  await fs.rmdir(taskFolderRoot).catch(() => undefined)
}
