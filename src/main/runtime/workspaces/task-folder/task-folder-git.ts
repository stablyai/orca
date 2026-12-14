import fs from 'node:fs/promises'
import path from 'node:path'
import { parseWslUncPath } from '../../../../shared/file-access/wsl-paths'
import { gitExecFileAsync } from '../../../git/command-runner/git-exec-file'
import { resolveRemoteTrackingBase } from '../../repositories/remote-tracking-base-resolution'
import { runRemoteTrackingBaseFetch } from '../../repositories/runtime-remote-tracking-base-fetch'
import { trackSameNameRemoteBase } from '../../../git/worktrees/creation/worktree-add'
import { removeSymlinkOrJunction } from './task-folder-symlink'
import { refuseWslHostWindowsDrivePath } from '../../terminal/launch/wsl-host-windows-drive-guard'

export type TaskFolderRollbackItem = {
  kind: 'git' | 'folder'
  sourcePath: string
  checkoutPath: string
  createdBranch?: string
}

export async function rollbackTaskFolderItems(
  items: readonly TaskFolderRollbackItem[],
  taskRootPath?: string
): Promise<void> {
  const normalizedRoot = taskRootPath ? path.resolve(taskRootPath) : null
  for (const item of items.toReversed()) {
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
  const status = await runTaskFolderGit(checkoutPath, [
    'status',
    '--porcelain',
    '--untracked-files=normal'
  ])
  return status.length > 0
}

export function taskFolderAnchorBases(
  anchor: { memberId: string; defaultBaseBranch?: string; defaultRemote?: string } | undefined,
  overrides: Record<string, string> | undefined
): { anchorOverrideBase?: string; anchorDefaultBase?: string } {
  if (!anchor) {
    return {}
  }
  const { memberId, defaultBaseBranch, defaultRemote } = anchor
  return {
    anchorOverrideBase: qualifyRefWithRemote(overrides?.[memberId], defaultRemote),
    anchorDefaultBase: qualifyRefWithRemote(
      defaultBaseBranch ?? (defaultRemote ? 'HEAD' : undefined),
      defaultRemote
    )
  }
}

function qualifyRefWithRemote(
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

type MemberBase = {
  repoPath: string
  memberDisplayName: string
  memberOverrideBase?: string
  requestedBaseBranch?: string
  memberDefaultBase?: string
  memberDefaultRemote?: string
  refreshRemoteBase?: boolean
}

async function resolveTaskFolderMemberBaseRef(args: MemberBase): Promise<string | undefined> {
  const rawRemote = args.memberDefaultRemote?.trim()
  const remote = assertSafeGitArg(rawRemote || 'origin', 'remote')
  const expand = (ref: string | undefined): string[] => {
    const trimmed = ref?.trim()
    if (!trimmed || trimmed.startsWith('-') || trimmed.includes('\0')) {
      return []
    }
    if (trimmed.startsWith('refs/') || trimmed.startsWith(`${remote}/`)) {
      return [trimmed]
    }
    return trimmed.includes('/')
      ? [trimmed, `${remote}/${trimmed}`]
      : [`${remote}/${trimmed}`, trimmed]
  }
  const override = args.memberOverrideBase?.trim()
  const projectBase = args.memberDefaultBase?.trim() || (rawRemote && `${remote}/HEAD`)
  const candidates = override
    ? expand(override)
    : [...expand(args.requestedBaseBranch), ...expand(projectBase)]
  const wslDistro = parseWslUncPath(args.repoPath)?.distro
  const options = wslDistro ? { wslDistro } : {}
  for (const ref of candidates) {
    const tracking = await resolveRemoteTrackingBase(args.repoPath, ref, options)
    const candidate = tracking?.ref ?? ref
    try {
      await runTaskFolderGit(args.repoPath, [
        'rev-parse',
        '--verify',
        '--quiet',
        '--end-of-options',
        `${candidate}^{commit}`
      ])
    } catch {
      // A member may have a local main but no origin/main.
      continue
    }
    if (tracking && args.refreshRemoteBase) {
      assertSafeGitArg(tracking.remote, 'remote')
      const target =
        tracking.branch === 'HEAD'
          ? await runTaskFolderGit(args.repoPath, ['symbolic-ref', '--quiet', tracking.ref]).catch(
              () => null
            )
          : tracking.ref
      const base =
        target === tracking.ref
          ? tracking
          : target && (await resolveRemoteTrackingBase(args.repoPath, target, options))
      if (!base || base.remote !== tracking.remote || base.branch === 'HEAD') {
        throw new Error(
          `Choose a base branch for "${args.memberDisplayName}". Could not resolve ${ref}.`
        )
      }
      try {
        await runRemoteTrackingBaseFetch(args.repoPath, base, options, 30_000)
      } catch (error) {
        throw new Error(
          `Could not refresh ${base.base} in "${args.memberDisplayName}". Check the remote and base branch.`,
          { cause: error }
        )
      }
      return base.ref
    }
    return candidate
  }
  const required = override || projectBase
  if (required) {
    throw new Error(
      `Base branch "${required}" was not found in project member "${args.memberDisplayName}"`
    )
  }
  return undefined
}

export async function addTaskFolderGitMember(
  args: MemberBase & {
    branchName: string
    checkoutPath: string
    checkoutExistingBranch?: boolean
  }
): Promise<boolean> {
  const branch = assertSafeGitArg(args.branchName, 'branch')
  if (await taskFolderBranchExists(args.repoPath, branch)) {
    if (!args.checkoutExistingBranch || args.memberOverrideBase?.trim()) {
      throw new Error(
        `Branch "${branch}" already exists in "${args.memberDisplayName}". Choose a different branch name.`
      )
    }
    await runTaskFolderGit(args.repoPath, [
      'worktree',
      'add',
      '--end-of-options',
      args.checkoutPath,
      branch
    ])
    return false
  }
  const base = await resolveTaskFolderMemberBaseRef(args)
  await runTaskFolderGit(args.repoPath, [
    'worktree',
    'add',
    '--no-track',
    '-b',
    branch,
    '--end-of-options',
    args.checkoutPath,
    ...(base ? [base] : [])
  ])
  if (base?.startsWith('refs/remotes/')) {
    const wslDistro = parseWslUncPath(args.checkoutPath)?.distro
    await trackSameNameRemoteBase(
      args.checkoutPath,
      branch,
      base.slice('refs/remotes/'.length),
      base,
      wslDistro ? { wslDistro } : {}
    )
  }
  return true
}
