import { HOSTS_BEFORE, isMethodMissing } from '#shared/older-versions/hosts-before'
import {
  isWslUncPathForCallerLinuxPath,
  isWslUncPathForLinuxMountedPath
} from '#shared/file-access/wsl-path-aliases'
import type { RuntimeClient } from '../runtime/client'
import { getWslCallerDistro } from '../hosts/wsl-caller-distro'
import { RuntimeClientError, RuntimeRpcFailureError } from '../runtime/connection/types'

async function listFolderPaths(client: RuntimeClient): Promise<string[]> {
  try {
    const { result } = await client.call('folderWorkspace.list')
    return result.folderWorkspaces.map((folder) => folder.folderPath)
  } catch (error) {
    // An older host has no folder catalog; its worktrees still translate.
    if (error instanceof RuntimeRpcFailureError && isMethodMissing(error, HOSTS_BEFORE.v1_4_61)) {
      return []
    }
    throw error
  }
}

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
  const [worktrees, folderPaths] = await Promise.all([
    client.call('worktree.list', { limit: 10_000 }),
    listFolderPaths(client)
  ])
  const storedPaths = worktrees.result.worktrees.map((worktree) => worktree.path)
  for (const { taskFolderRoot } of worktrees.result.worktrees) {
    if (taskFolderRoot) {
      storedPaths.push(taskFolderRoot)
    }
  }
  const matches = [
    ...new Set(
      [...storedPaths, ...folderPaths].filter((path) =>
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
