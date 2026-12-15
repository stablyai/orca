import type { Stats } from 'node:fs'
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
    return origin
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

async function readMarker(targetPath: string, name: string): Promise<Stats | null> {
  // Match nested discovery for bare markers, but never follow a .git symlink.
  const inspect = name === '.git' ? lstat : stat
  return inspect(path.join(targetPath, name)).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') {
      return null
    }
    throw error
  })
}

async function isBareRepository(targetPath: string): Promise<boolean> {
  if (!(await readMarker(targetPath, 'HEAD'))?.isFile()) {
    return false
  }
  const [objects, refs] = await Promise.all([
    readMarker(targetPath, 'objects'),
    readMarker(targetPath, 'refs')
  ])
  if (!objects?.isDirectory() || !refs?.isDirectory()) {
    return false
  }
  // A child of a bare repository can inherit its parent's Git context.
  const output = await runTaskFolderGit(targetPath, [
    'rev-parse',
    '--is-bare-repository',
    '--git-dir'
  ])
  const [bare, gitDir] = output.split(/\r?\n/)
  return bare === 'true' && gitDir === '.'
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
  const marker = await readMarker(targetPath, '.git')
  if (!marker && !(await isBareRepository(targetPath))) {
    return { ...member, kind: 'folder' }
  }
  if (marker) {
    if (!marker.isDirectory() && !marker.isFile()) {
      throw new Error(`Invalid Git marker in ${targetPath}`)
    }
    // An empty .git directory lets Git fall back to a parent checkout.
    const root = await runTaskFolderGit(targetPath, [
      'rev-parse',
      '--is-inside-work-tree',
      '--show-prefix'
    ])
    if (root !== 'true') {
      throw new Error(`Not a Git worktree root: ${targetPath}`)
    }
  }

  // Probing an unregistered folder must not follow config includes outside the repository.
  const remoteUrl = projectRemoteUrl(
    await runTaskFolderGit(targetPath, [
      'config',
      '--local',
      '--no-includes',
      '--get',
      'remote.origin.url'
    ]).catch((error: unknown) => {
      if (error && typeof error === 'object' && 'code' in error && error.code === 1) {
        return ''
      }
      throw error
    })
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
