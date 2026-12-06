import fs from 'node:fs/promises'
import path from 'node:path'
import { isDescendantOrEqual } from '../../../filesystem/local-file-io/filesystem-path-containment'

export type TaskFolderRootIdentity = {
  rootPath: string
  canonicalRoot: string
  dev: number
  ino: number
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
    rootPath: path.resolve(taskFolderRoot),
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
  if (!isDescendantOrEqual(resolvedTarget, identity.rootPath)) {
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
  return parentCanonical !== null && isDescendantOrEqual(parentCanonical, identity.canonicalRoot)
}

/** Reads a manifest only if it is a real regular file (never a symlink). */
export async function readRealManifestFile(manifestPath: string): Promise<string | null> {
  const stat = await fs.lstat(manifestPath).catch(() => null)
  if (!stat || stat.isSymbolicLink() || !stat.isFile()) {
    return null
  }
  return fs.readFile(manifestPath, 'utf8').catch(() => null)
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
    if (stat?.isSymbolicLink()) {
      await removeSymlinkOrJunction(candidate).catch(() => undefined)
    }
  }

  const normalizedRoot = identity.rootPath
  for (const checkoutPath of memberCheckoutPaths) {
    let dir = path.dirname(path.resolve(checkoutPath))
    while (dir !== normalizedRoot && dir.startsWith(`${normalizedRoot}${path.sep}`)) {
      if (!(await assertPathContainedWithoutIntermediateSymlinks(identity, dir))) {
        break
      }
      const stat = await fs.lstat(dir).catch(() => null)
      if (!stat || stat.isSymbolicLink() || !stat.isDirectory()) {
        break
      }
      await fs.rmdir(dir).catch(() => undefined)
      dir = path.dirname(dir)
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
