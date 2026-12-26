import fs from 'node:fs/promises'
import path from 'node:path'
import type { TaskFolderMemberCheckout } from '../../../../shared/project/task-folder/task-folder-types'
import { isENOENT } from '../../../filesystem/local-file-io/filesystem-path-containment'
import { resolveGitCommonDir, resolveGitDir } from '../../../git/source-control/resolve-git-dir'
import { assertWslUncPathRunning } from '../../../wsl/filesystem/wsl-unc-access-gate'
import { companionMarkerInodeMatches } from '../task-folder/companion-marker-identity'
import { isCanonicalPathContained } from '../task-folder/task-folder-symlink'

async function canonicalDirectory(directory: string, roots?: readonly string[]): Promise<string> {
  await assertWslUncPathRunning(directory)
  const real = await fs.realpath(directory)
  if (roots && !roots.some((root) => isCanonicalPathContained(real, root))) {
    throw new Error('Git metadata is outside authorized workspace roots')
  }
  return real
}

// An anchor has no recorded gitdir. Check each directory before reading the next pointer.
async function commonDirectory(checkout: string, roots: readonly string[]): Promise<string> {
  const root = await canonicalDirectory(checkout, roots)
  const marker = path.join(root, '.git')
  const entry = await fs.lstat(marker)
  if (!entry.isDirectory() && !entry.isFile()) {
    throw new Error('The member checkout is unavailable.')
  }
  const gitDir = await canonicalDirectory(
    entry.isDirectory() ? marker : await resolveGitDir(root),
    roots
  )
  return checkedCommonDirectory(gitDir, roots)
}

async function checkedCommonDirectory(gitDir: string, roots?: readonly string[]): Promise<string> {
  try {
    const pointer = await fs.lstat(path.join(gitDir, 'commondir'))
    if (!pointer.isFile()) {
      throw new Error('Invalid Git common directory pointer')
    }
  } catch (error) {
    if (isENOENT(error)) {
      return gitDir
    }
    throw error
  }
  return canonicalDirectory(await resolveGitCommonDir(gitDir), roots)
}

export async function assertStatusMemberCheckout(
  member: TaskFolderMemberCheckout,
  overviewRoots: readonly string[] | undefined
): Promise<void> {
  const { checkoutPath, sourcePath, gitMarkerInode, gitdirPath } = member
  const [dir, marker] = await Promise.all([
    fs.lstat(checkoutPath),
    fs.lstat(path.join(checkoutPath, '.git'))
  ])
  if (!dir.isDirectory() || (!marker.isFile() && !marker.isDirectory())) {
    throw new Error('The member checkout is unavailable.')
  }
  if (!overviewRoots) {
    return
  }

  // Only the picker reads the host's registered identity here. Avoid a Git subprocess per comparison.
  const changed = new Error('The repository checkout has been replaced.')
  if (gitMarkerInode && !companionMarkerInodeMatches(gitMarkerInode, marker.ino)) {
    throw changed
  }
  if (gitdirPath) {
    const [recorded, actual] = await Promise.all([
      canonicalDirectory(gitdirPath),
      resolveGitDir(checkoutPath).then(canonicalDirectory)
    ])
    if (recorded !== actual) {
      throw changed
    }
    // Git creates a companion at <common>/worktrees/<id>. The recorded path pins its
    // common directory even when the host keeps Git storage outside the workspace.
    const parent = path.dirname(recorded)
    const expected = path.basename(parent) === 'worktrees' ? path.dirname(parent) : recorded
    if ((await checkedCommonDirectory(recorded)) !== expected) {
      throw changed
    }
    return
  }
  const [expected, actual] = await Promise.all([
    commonDirectory(sourcePath, overviewRoots),
    commonDirectory(checkoutPath, overviewRoots)
  ])
  if (expected !== actual) {
    throw changed
  }
}
