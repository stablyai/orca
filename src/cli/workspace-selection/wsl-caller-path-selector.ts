import {
  isWslUncPathForCallerLinuxPath,
  isWslUncPathForLinuxMountedPath
} from '#shared/file-access/wsl-path-aliases'
import type { RuntimeClient } from '../runtime/client'
import { getWslCallerDistro } from '../hosts/wsl-caller-distro'
import { RuntimeClientError } from '../runtime/connection/types'

/** Resolve Linux selectors to stored UNC paths here, where the caller's distro is known. Worktrees
 * and folder workspaces translate alike; two different stored spellings refuse rather than guess. */
export async function resolveCallerDistroPathSelector(
  selector: string,
  cwd: string,
  client: RuntimeClient
): Promise<string> {
  // A /mnt path needs no distro proof; a Linux selector needs the caller's, which the bridge keeps
  // even when the cwd is a drive path rather than a UNC one.
  const callerDistro = getWslCallerDistro(cwd)
  const linuxPath = selector.startsWith('path:') ? selector.slice(5) : callerDistro ? selector : ''
  const isLinuxMountedPath = /^\/mnt\/[A-Za-z](?:\/|$)/.test(linuxPath)
  if (
    (!callerDistro && !isLinuxMountedPath) ||
    client.isRemote ||
    !linuxPath.startsWith('/') ||
    linuxPath.startsWith('//') ||
    // Backslash is a legal Linux filename character but a separator once a path reads as UNC.
    linuxPath.includes('\\')
  ) {
    return selector
  }
  const [worktrees, folders] = await Promise.all([
    client.call('worktree.list', { limit: 10_000 }),
    client.call('folderWorkspace.list')
  ])
  const storedPaths = worktrees.result.worktrees.map((worktree) => worktree.path)
  for (const { taskFolderRoot } of worktrees.result.worktrees) {
    if (taskFolderRoot) {
      storedPaths.push(taskFolderRoot)
    }
  }
  const matches = [
    ...new Set(
      [
        ...storedPaths,
        ...folders.result.folderWorkspaces.map((folder) => folder.folderPath)
      ].filter((path) =>
        isLinuxMountedPath
          ? isWslUncPathForLinuxMountedPath(path, linuxPath)
          : isWslUncPathForCallerLinuxPath(path, linuxPath, callerDistro!)
      )
    )
  ]
  if (matches.length > 1) {
    throw new RuntimeClientError(
      'selector_ambiguous',
      `More than one stored path matches ${selector}. Pass one of: ${matches.map((path) => `path:${path}`).join(', ')}.`
    )
  }
  // Preserve unmatched input verbatim; synthesizing a UNC path could guess the wrong distro.
  return matches.length === 1 ? `path:${matches[0]}` : selector
}
