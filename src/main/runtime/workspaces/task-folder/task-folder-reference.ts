import fs from 'node:fs/promises'
import path from 'node:path'
import type { TaskFolderMemberCheckout } from '../../../../shared/project/task-folder/task-folder-types'
import { parseWslUncPath } from '../../../../shared/file-access/wsl-paths'
import { gitExecFileAsync } from '../../../git/command-runner/git-exec-file'
import type { ResolvedWorktreeMember } from './project-worktree-member-plan'
import { resolveTaskFolderMemberBaseRef } from './task-folder-git'
import {
  assertPathContainedWithoutIntermediateSymlinks,
  type TaskFolderRootIdentity
} from './task-folder-symlink'

export async function materializeTaskFolderReference(
  member: ResolvedWorktreeMember,
  checkoutPath: string,
  relativePath: string,
  baseBranch?: string
): Promise<TaskFolderMemberCheckout> {
  const base = await resolveTaskFolderMemberBaseRef({
    repoPath: member.sourcePath,
    memberDisplayName: member.displayName,
    memberOverrideBase: baseBranch,
    memberDefaultBase: member.defaultBaseBranch,
    memberDefaultRemote: member.defaultRemote
  })
  const wsl = parseWslUncPath(member.sourcePath)
  await fs.mkdir(checkoutPath)
  try {
    const indexDir = await fs.mkdtemp(path.join(path.dirname(checkoutPath), '.orca-reference-'))
    try {
      const indexPath = path.join(indexDir, 'index')
      const options = {
        cwd: member.sourcePath,
        ...(wsl ? { wslDistro: wsl.distro } : {}),
        env: { ...process.env, GIT_INDEX_FILE: parseWslUncPath(indexPath)?.linuxPath ?? indexPath }
      }
      await gitExecFileAsync(['read-tree', base ?? 'HEAD'], options)
      const prefix =
        parseWslUncPath(checkoutPath)?.linuxPath ?? checkoutPath.split(path.sep).join('/')
      // Reference files must not expose the source checkout through a tracked symlink.
      await gitExecFileAsync(
        ['-c', 'core.symlinks=false', 'checkout-index', '--all', '--prefix', `${prefix}/`],
        options
      )
    } finally {
      await fs.rm(indexDir, { recursive: true, force: true })
    }
    const files = await fs.readdir(checkoutPath, { recursive: true, withFileTypes: true })
    for (const file of files) {
      if (file.isFile()) {
        await fs.chmod(path.join(file.parentPath, file.name), 0o444)
      }
    }
    const stat = await fs.lstat(checkoutPath)
    return {
      memberId: member.memberId,
      displayName: member.displayName,
      sourcePath: member.sourcePath,
      kind: 'reference',
      checkoutPath,
      relativePath,
      referenceDirectoryInode: `${stat.dev}:${stat.ino}`
    }
  } catch (error) {
    await fs.rm(checkoutPath, { recursive: true, force: true })
    throw error
  }
}

export async function removeTaskFolderReference(
  root: TaskFolderRootIdentity | null,
  member: TaskFolderMemberCheckout
): Promise<void> {
  if (!root) {
    return
  }
  if (!(await assertPathContainedWithoutIntermediateSymlinks(root, member.checkoutPath))) {
    throw new Error(`Cannot safely remove reference ${member.displayName}`)
  }
  const stat = await fs.lstat(member.checkoutPath).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') {
      return null
    }
    throw error
  })
  if (!stat) {
    return
  }
  if (
    !stat.isDirectory() ||
    path.resolve(member.checkoutPath) === root.rootPath ||
    member.referenceDirectoryInode !== `${stat.dev}:${stat.ino}`
  ) {
    throw new Error(`Reference directory identity changed for "${member.displayName}"`)
  }
  await fs.rm(member.checkoutPath, { recursive: true, force: true })
}
