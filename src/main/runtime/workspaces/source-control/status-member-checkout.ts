import fs from 'node:fs/promises'
import path from 'node:path'
import type { TaskFolderMemberCheckout } from '../../../../shared/project/task-folder/task-folder-types'
import { resolveGitCommonDir, resolveGitDir } from '../../../git/source-control/resolve-git-dir'
import { assertWslUncPathRunning } from '../../../wsl/filesystem/wsl-unc-access-gate'
import { companionMarkerInodeMatches } from '../task-folder/companion-marker-identity'

async function canonicalDirectory(directory: string): Promise<string> {
  await assertWslUncPathRunning(directory)
  return fs.realpath(directory)
}

async function commonDirectory(checkout: string): Promise<string> {
  await assertWslUncPathRunning(checkout)
  const gitDir = await canonicalDirectory(await resolveGitDir(checkout))
  return canonicalDirectory(await resolveGitCommonDir(gitDir))
}

export async function assertStatusMemberCheckout(
  member: TaskFolderMemberCheckout,
  verifyIdentity: boolean
): Promise<void> {
  const { checkoutPath, sourcePath, gitMarkerInode, gitdirPath } = member
  const [dir, marker] = await Promise.all([
    fs.lstat(checkoutPath),
    fs.lstat(path.join(checkoutPath, '.git'))
  ])
  if (!dir.isDirectory() || (!marker.isFile() && !marker.isDirectory())) {
    throw new Error('The member checkout is unavailable.')
  }
  if (!verifyIdentity) {
    return
  }

  // Only the picker reads the host's registered identity here. Avoid a Git subprocess per comparison.
  const changed = new Error('The repository checkout has been replaced.')
  if (gitMarkerInode && !companionMarkerInodeMatches(gitMarkerInode, marker.ino)) {
    throw changed
  }
  const [expected, actual] = gitdirPath
    ? await Promise.all([
        canonicalDirectory(gitdirPath),
        resolveGitDir(checkoutPath).then(canonicalDirectory)
      ])
    : await Promise.all([commonDirectory(sourcePath), commonDirectory(checkoutPath)])
  if (expected !== actual) {
    throw changed
  }
}
