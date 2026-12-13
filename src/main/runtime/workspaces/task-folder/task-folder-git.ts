import fs from 'node:fs/promises'
import path from 'node:path'
import { parseWslUncPath } from '../../../../shared/file-access/wsl-paths'
import { gitExecFileAsync } from '../../../git/command-runner/git-exec-file'
import { removeSymlinkOrJunction } from './task-folder-symlink'
import { refuseWslHostWindowsDrivePath } from '../../terminal/launch/wsl-host-windows-drive-guard'

export type TaskFolderRollbackItem = {
  kind: 'git' | 'folder'
  sourcePath: string
  checkoutPath: string
  createdBranch?: string
}

/** Orders paths deepest first (ties keep their order) so a nested checkout goes before the checkout containing it. */
export function sortDeepestFirst<T>(items: readonly T[], getPath: (item: T) => string): T[] {
  const depth = (item: T): number => path.resolve(getPath(item)).split(path.sep).length
  return items.toSorted((left, right) => depth(right) - depth(left))
}

export async function rollbackTaskFolderItems(
  items: readonly TaskFolderRollbackItem[],
  taskRootPath?: string
): Promise<void> {
  const normalizedRoot = taskRootPath ? path.resolve(taskRootPath) : null
  for (const item of sortDeepestFirst(items.toReversed(), (entry) => entry.checkoutPath)) {
    try {
      if (item.kind === 'folder') {
        await removeSymlinkOrJunction(item.checkoutPath)
      } else {
        await runTaskFolderGit(item.sourcePath, [
          'worktree',
          'remove',
          '--force',
          '--',
          item.checkoutPath
        ])
        if (item.createdBranch && !item.createdBranch.startsWith('-')) {
          await runTaskFolderGit(item.sourcePath, ['branch', '-D', '--', item.createdBranch]).catch(
            () => undefined
          )
        }
      }
      if (normalizedRoot) {
        let dir = path.dirname(path.resolve(item.checkoutPath))
        while (dir !== normalizedRoot && dir.startsWith(`${normalizedRoot}${path.sep}`)) {
          await fs.rmdir(dir).catch(() => undefined)
          dir = path.dirname(dir)
        }
      }
    } catch {
      // Best-effort rollback for partial failures.
    }
  }
}

export async function runTaskFolderGit(cwd: string, args: readonly string[]): Promise<string> {
  // Every member worktree (plain-folder and Git-anchored) is added here; a WSL host's Windows
  // drive never gets one, whatever the catalog says.
  if (args[0] === 'worktree' && args[1] === 'add') {
    await refuseWslHostWindowsDrivePath(cwd)
  }
  const wslDistro = parseWslUncPath(cwd)?.distro
  const result = await gitExecFileAsync([...args], {
    cwd,
    ...(wslDistro ? { wslDistro } : {})
  })
  return result.stdout.trim()
}

export async function isTaskFolderGitDirty(checkoutPath: string): Promise<boolean> {
  const status = await runTaskFolderGit(checkoutPath, ['status', '--porcelain'])
  return status.length > 0
}

export function qualifyRefWithRemote(
  ref: string | undefined,
  remote: string | undefined
): string | undefined {
  const trimmed = ref?.trim()
  if (!trimmed || trimmed.startsWith('-') || trimmed.includes('\0')) {
    return undefined
  }
  const cleanRemote = remote?.trim()
  if (
    cleanRemote &&
    !cleanRemote.startsWith('-') &&
    !cleanRemote.includes('\0') &&
    !trimmed.includes('/')
  ) {
    return `${cleanRemote}/${trimmed}`
  }
  return trimmed
}

export function assertSafeGitArg(value: string, label: string): string {
  const trimmed = value.trim()
  if (!trimmed || trimmed.startsWith('-') || trimmed.includes('\0')) {
    throw new Error(`Invalid git ${label}: ${value}`)
  }
  return trimmed
}

export async function taskFolderBranchExists(
  repoPath: string,
  branchName: string
): Promise<boolean> {
  if (!branchName.trim() || branchName.trim().startsWith('-') || branchName.includes('\0')) {
    return false
  }
  try {
    await runTaskFolderGit(repoPath, [
      'show-ref',
      '--verify',
      '--quiet',
      `refs/heads/${branchName}`
    ])
    return true
  } catch {
    return false
  }
}

/** Resolves a TaskFolder member's base commit ref: an explicit override must resolve, else requested base -> member default (with remote prefix). */
export async function resolveTaskFolderMemberBaseRef(args: {
  repoPath: string
  memberDisplayName: string
  memberOverrideBase?: string
  requestedBaseBranch?: string
  memberDefaultBase?: string
  memberDefaultRemote?: string
}): Promise<string | undefined> {
  const rawRemote = args.memberDefaultRemote?.trim()
  const remote =
    rawRemote && !rawRemote.startsWith('-') && !rawRemote.includes('\0') ? rawRemote : 'origin'
  const expand = (ref: string | undefined): string[] => {
    const trimmed = ref?.trim()
    if (!trimmed || trimmed.startsWith('-') || trimmed.includes('\0')) {
      return []
    }
    // Why: git DWIM does not map `feature/foo` to `origin/feature/foo`, so try the remote form after the literal ref.
    return trimmed.includes('/')
      ? [trimmed, `${remote}/${trimmed}`]
      : [`${remote}/${trimmed}`, trimmed]
  }
  const override = args.memberOverrideBase?.trim()
  // Why: a typo'd override must fail instead of silently creating the member from another base.
  const candidates = override
    ? expand(override)
    : [...expand(args.requestedBaseBranch), ...expand(args.memberDefaultBase)]
  for (const ref of candidates) {
    try {
      await runTaskFolderGit(args.repoPath, [
        'rev-parse',
        '--verify',
        '--quiet',
        '--end-of-options',
        `${ref}^{commit}`
      ])
      return ref
    } catch {
      // Try next candidate or fall back to HEAD.
    }
  }
  if (override) {
    throw new Error(
      `Base branch "${override}" was not found in project member "${args.memberDisplayName}"`
    )
  }
  return undefined
}
