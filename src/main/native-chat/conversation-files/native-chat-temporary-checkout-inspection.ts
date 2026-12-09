import { temporaryIgnoredGeneratedPaths } from './native-chat-temporary-recovery-files'
import { lstat, readFile, realpath } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import {
  scanTemporaryArchiveFiles,
  sameTemporaryArchiveFiles,
  type TemporaryArchiveFile
} from './native-chat-temporary-archive-files.ts'
import type { TemporaryStorageGit } from './native-chat-temporary-archive-git.ts'

export type TemporaryCheckoutSnapshot = {
  excludedGenerated: string[]
  files: TemporaryArchiveFile[]
  gitDirectory: string
  commonDirectory: string
  head: string
  administrativeFiles: TemporaryArchiveFile[] | null
  objects: TemporaryArchiveFile[] | null
}

export async function inspectTemporaryCheckoutForArchive(
  path: string,
  scopeRoot: string,
  now: number,
  idleMs: number,
  git: TemporaryStorageGit,
  stopped: () => boolean
): Promise<TemporaryCheckoutSnapshot> {
  const scope = await realpath(scopeRoot)
  const root = await realpath(path)
  const part = relative(scope, root)
  if (
    !part ||
    isAbsolute(part) ||
    part === '..' ||
    part.startsWith(`..${sep}`) ||
    root !== resolve(path)
  ) {
    throw new Error('Checkout is outside owned plain storage')
  }
  const marker = await lstat(join(path, '.git'))
  if (marker.isSymbolicLink() || (!marker.isDirectory() && !marker.isFile())) {
    throw new Error('Checkout Git marker is unverified')
  }
  if (
    (await git(path, ['config', '--get', '--default=sha1', 'extensions.objectFormat'])).trim() !==
    'sha1'
  ) {
    throw new Error('Recovery of this Git object format is unavailable')
  }
  if ((await realpath((await git(path, ['rev-parse', '--show-toplevel'])).trim())) !== root) {
    throw new Error('Checkout Git working directory is outside this temporary copy')
  }
  const gitDirectory = await realpath(
    resolve(path, (await git(path, ['rev-parse', '--git-dir'])).trim())
  )
  const commonDirectory = await realpath(
    resolve(path, (await git(path, ['rev-parse', '--git-common-dir'])).trim())
  )
  const linked = gitDirectory !== commonDirectory
  if (linked && dirname(gitDirectory) !== join(commonDirectory, 'worktrees')) {
    throw new Error('External Git directory is not a private linked worktree')
  }
  if (!linked && !marker.isDirectory()) {
    throw new Error('Separate external Git directories are retained')
  }
  for (const folder of [gitDirectory, commonDirectory, join(commonDirectory, 'objects')]) {
    const info = await lstat(folder)
    if (!info.isDirectory() || info.isSymbolicLink()) {
      throw new Error('Checkout metadata must be a plain directory')
    }
  }
  if (linked && (await lstat(join(gitDirectory, 'locked')).catch(() => null))) {
    throw new Error('Linked worktree is locked')
  }
  if (linked && (await lstat(join(gitDirectory, 'modules')).catch(() => null))) {
    throw new Error('Linked submodule stores are retained')
  }
  if (await lstat(join(commonDirectory, 'shallow')).catch(() => null)) {
    throw new Error('Shallow checkout needs a complete history before archival')
  }
  if ((await git(path, ['config', '--get', '--default=', 'extensions.partialClone'])).trim()) {
    throw new Error('Partial clone needs complete objects before archival')
  }
  if (
    (await git(path, ['config', '--get', '--default=files', 'extensions.refStorage'])).trim() !==
    'files'
  ) {
    throw new Error('Recovery of this Git ref storage is unavailable')
  }
  const excludedGenerated = await temporaryIgnoredGeneratedPaths(path, git)
  const files = await scanTemporaryArchiveFiles(path, stopped, excludedGenerated)
  const administrativeFiles = linked ? await scanTemporaryArchiveFiles(gitDirectory, stopped) : null
  for (const file of [...files, ...(administrativeFiles ?? [])]) {
    if (
      file.kind === 'symlink' &&
      (administrativeFiles?.includes(file) || file.path.startsWith('.git/'))
    ) {
      throw new Error('Git metadata symlinks cannot be safely archived')
    }
    if (
      administrativeFiles?.includes(file) &&
      (file.path.endsWith('.lock') || file.path.startsWith('sharedindex.'))
    ) {
      throw new Error('Linked Git index is locked or split')
    }
    const identity = file.identity.split(':')
    if (Math.max(Number(identity[4]), Number(identity[5] || 0)) / 1_000_000 > now - idleMs) {
      throw new Error('Checkout was used recently')
    }
  }
  let head: string
  try {
    head = (await git(path, ['rev-parse', '--verify', 'HEAD'])).trim()
  } catch (error) {
    const symbolic = /^ref: (refs\/heads\/[^\s]+)\r?\n?$/.exec(
      await readFile(join(gitDirectory, 'HEAD'), 'utf8')
    )
    if (
      !symbolic ||
      (await git(path, ['for-each-ref', '--format=%(refname)', symbolic[1]]))
        .split('\n')
        .includes(symbolic[1])
    ) {
      throw error
    }
    head = ''
  }
  return {
    excludedGenerated,
    files,
    gitDirectory,
    commonDirectory,
    head,
    administrativeFiles,
    objects: linked ? null : await scanTemporaryArchiveFiles(join(path, '.git', 'objects'), stopped)
  }
}

export async function temporaryCheckoutUnchanged(
  current: string,
  snapshot: TemporaryCheckoutSnapshot,
  stopped: () => boolean
): Promise<boolean> {
  const currentFiles = await scanTemporaryArchiveFiles(current, stopped, snapshot.excludedGenerated)
  if (!sameTemporaryArchiveFiles(snapshot.files, currentFiles)) {
    return false
  }
  if (snapshot.administrativeFiles) {
    return sameTemporaryArchiveFiles(
      snapshot.administrativeFiles,
      await scanTemporaryArchiveFiles(snapshot.gitDirectory, stopped)
    )
  }
  const objects = await scanTemporaryArchiveFiles(join(current, '.git', 'objects'), stopped)
  return snapshot.objects !== null && sameTemporaryArchiveFiles(snapshot.objects, objects)
}
