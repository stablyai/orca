import { lstat, realpath, stat } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { normalizeRuntimePathForComparison } from '#shared/file-access/cross-platform-path'
import { parseWslUncPath, toWindowsWslUncPath } from '#shared/file-access/wsl-paths'
import { readGitAdminFile } from '#shared/git/metadata/git-common-directory'
import {
  resolveGitMetadataPath,
  type GitMetadataPathOptions
} from '#shared/git/metadata/git-metadata-path'
import { parseGitdirMarkerPayload } from '#shared/git/metadata/gitdir-marker-payload'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'

function isDotGitBasename(filePath: string): boolean {
  const name = basename(filePath)
  const caseInsensitive = process.platform === 'win32' && parseWslUncPath(filePath) === null
  return caseInsensitive ? name.toLowerCase() === '.git' : name === '.git'
}

/** Match Git's `is_git_directory`: a real common git dir holds a `HEAD` file and `objects` dir. */
async function isGitDirectory(dirPath: string): Promise<boolean> {
  const [head, objects] = await Promise.all([
    stat(join(dirPath, 'HEAD')).catch(() => null),
    stat(join(dirPath, 'objects')).catch(() => null)
  ])
  return Boolean(head?.isFile() && objects?.isDirectory())
}

function isSameOrAncestorPath(ancestor: string, descendant: string): boolean {
  const a = normalizeRuntimePathForComparison(ancestor)
  const d = normalizeRuntimePathForComparison(descendant)
  return a === d || d.startsWith(a.endsWith('/') ? a : `${a}/`)
}

async function isSameDirectory(a: string, b: string): Promise<boolean> {
  const [left, right] = await Promise.all([
    stat(a, { bigint: true }).catch(() => null),
    stat(b, { bigint: true }).catch(() => null)
  ])
  if (!left?.isDirectory() || !right?.isDirectory()) {
    return false
  }
  if (left.dev !== 0n && right.dev !== 0n && left.ino !== 0n && right.ino !== 0n) {
    return left.dev === right.dev && left.ino === right.ino
  }
  return normalizeRuntimePathForComparison(a) === normalizeRuntimePathForComparison(b)
}

async function isSameOrAncestorDirectory(ancestor: string, descendant: string): Promise<boolean> {
  if (isSameOrAncestorPath(ancestor, descendant)) {
    return true
  }
  const target = await stat(ancestor, { bigint: true }).catch(() => null)
  if (!target?.isDirectory() || target.dev === 0n || target.ino === 0n) {
    return false
  }
  let current = descendant
  for (;;) {
    const info = await stat(current, { bigint: true }).catch(() => null)
    if (info?.isDirectory() && info.dev === target.dev && info.ino === target.ino) {
      return true
    }
    const parent = dirname(current)
    if (parent === current) {
      return false
    }
    current = parent
  }
}

/** The nearest folder at or above this one holding a `.git`; one that can't be read counts. */
export async function enclosingCheckoutRoot(folder: string): Promise<string | null> {
  for (let dir = folder; ; dir = dirname(dir)) {
    if (
      await lstat(join(dir, '.git')).then(
        () => true,
        (error) => !isDefinitiveAbsence(error)
      )
    ) {
      return dir
    }
    if (dirname(dir) === dir) {
      return null
    }
  }
}

/** Claude Code 2.1.63+ keys workspace trust on the main git checkout root (or bare common git dir)
 *  for linked worktrees and subdirectories, and on the submodule root for submodules. */
export async function resolveClaudeGitTrustRoot(workspacePath: string): Promise<string | null> {
  let dir = await realpath(workspacePath).catch(() => resolve(workspacePath))
  for (;;) {
    const dotGit = join(dir, '.git')
    try {
      const entry = await lstat(dotGit)
      if (entry.isDirectory()) {
        return dir
      }
      if (entry.isSymbolicLink()) {
        // Never follow a symlinked .git file into another checkout's worktree pointer.
        return (await stat(dotGit).catch(() => null))?.isDirectory() ? dir : null
      }
      if (entry.isFile()) {
        const wslBase = parseWslUncPath(dir)
        // Keep WSL guest pointers (including /mnt/<drive>) in the distro UNC namespace.
        const metadataOptions: GitMetadataPathOptions = wslBase
          ? { translateGuestPath: (linuxPath) => toWindowsWslUncPath(linuxPath, wslBase.distro) }
          : {}
        const content = await readGitAdminFile(dotGit)
        const marker = content ? parseGitdirMarkerPayload(content) : null
        if (!marker) {
          return null
        }
        const rawGitDir = resolveGitMetadataPath(dir, marker, metadataOptions)
        const gitDir = rawGitDir ? await realpath(rawGitDir).catch(() => null) : null
        if (!gitDir) {
          return null
        }
        const commondir = (await readGitAdminFile(join(gitDir, 'commondir')))?.trim()
        if (!commondir) {
          return dir
        }
        const rawCommonDir = resolveGitMetadataPath(gitDir, commondir, metadataOptions)
        const commonDir = rawCommonDir ? await realpath(rawCommonDir).catch(() => null) : null
        if (!commonDir) {
          return dir
        }
        // Mirror Claude Code: follow worktree pointers only into a real git common dir's worktrees with a valid backlink.
        const backlink = (await readGitAdminFile(join(gitDir, 'gitdir')))?.trim()
        const rawLinkedDotGit = backlink
          ? resolveGitMetadataPath(gitDir, backlink, metadataOptions)
          : null
        if (!rawLinkedDotGit || !isDotGitBasename(rawLinkedDotGit)) {
          return dir
        }
        const [canonicalDir, linkedDir, expectedWorktreesDir, validCommonDir] = await Promise.all([
          realpath(dir).catch(() => dir),
          realpath(dirname(rawLinkedDotGit)).catch(() => null),
          realpath(join(commonDir, 'worktrees')).catch(() => null),
          isGitDirectory(commonDir)
        ])
        if (
          !validCommonDir ||
          !linkedDir ||
          !expectedWorktreesDir ||
          (await isSameOrAncestorDirectory(gitDir, canonicalDir)) ||
          !(await isSameDirectory(dirname(gitDir), expectedWorktreesDir)) ||
          !(await isSameDirectory(linkedDir, canonicalDir))
        ) {
          return dir
        }
        return isDotGitBasename(commonDir) ? dirname(commonDir) : commonDir
      }
      return null
    } catch (error) {
      if (!isDefinitiveAbsence(error)) {
        return null
      }
    }
    const parent = dirname(dir)
    if (parent === dir) {
      return null
    }
    dir = parent
  }
}
