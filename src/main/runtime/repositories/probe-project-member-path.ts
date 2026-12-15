import { lstat, stat } from 'node:fs/promises'
import path from 'node:path'
import { stripCredentialsFromMessage } from '../../../shared/git/remotes/git-remote-error'
import {
  normalizeGitRemoteUrl,
  type GitRemoteIdentity
} from '../../../shared/git/remotes/git-remote-identity'
import { refuseWslHostWindowsDrivePath } from '../terminal/launch/wsl-host-windows-drive-guard'
import { runTaskFolderGit } from '../workspaces/task-folder/task-folder-git'

export async function probeProjectMemberPath(memberPath: string): Promise<{
  path: string
  displayName: string
  kind: 'git' | 'folder'
  gitRemoteIdentity?: GitRemoteIdentity
}> {
  if (!path.isAbsolute(memberPath)) {
    throw new Error('Choose an absolute folder path.')
  }
  const targetPath = path.resolve(memberPath)
  await refuseWslHostWindowsDrivePath(targetPath)
  if (!(await stat(targetPath)).isDirectory()) {
    throw new Error('Choose a folder instead of a file.')
  }
  const member = { path: targetPath, displayName: path.basename(targetPath) || targetPath }
  const marker = await lstat(path.join(targetPath, '.git')).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') {
        return null
      }
      throw error
    }
  )
  if (!marker?.isDirectory() && !marker?.isFile()) {
    return { ...member, kind: 'folder' }
  }

  const remoteUrl = stripCredentialsFromMessage(
    await runTaskFolderGit(targetPath, ['config', '--get', 'remote.origin.url']).catch(() => '')
  ).trim()
  const canonicalKey = normalizeGitRemoteUrl(remoteUrl)
  return {
    ...member,
    kind: 'git',
    ...(canonicalKey
      ? { gitRemoteIdentity: { canonicalKey, remoteName: 'origin', remoteUrl } }
      : {})
  }
}
