import { lstat, stat } from 'node:fs/promises'
import path from 'node:path'
import {
  normalizeGitRemoteUrl,
  type GitRemoteIdentity
} from '../../../shared/git/remotes/git-remote-identity'
import { refuseWslHostWindowsDrivePath } from '../terminal/launch/wsl-host-windows-drive-guard'
import { runTaskFolderGit } from '../workspaces/task-folder/task-folder-git'

// The origin crosses the host boundary and is saved with the project.
function projectRemoteUrl(origin: string): string {
  if (!origin.includes('://')) {
    return origin.split(/[?#]/, 1)[0]
  }
  const url = URL.parse(origin)
  if (!url) {
    return ''
  }
  if (url.protocol !== 'ssh:') {
    url.username = ''
  }
  url.password = ''
  url.search = ''
  url.hash = ''
  return url.href
}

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
  if (!marker) {
    return { ...member, kind: 'folder' }
  }
  if (!marker.isDirectory() && !marker.isFile()) {
    throw new Error(`Invalid Git marker in ${targetPath}`)
  }

  const remoteUrl = projectRemoteUrl(
    await runTaskFolderGit(targetPath, ['config', '--local', '--get', 'remote.origin.url']).catch(
      (error: unknown) => {
        if (error && typeof error === 'object' && 'code' in error && error.code === 1) {
          return ''
        }
        throw error
      }
    )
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
