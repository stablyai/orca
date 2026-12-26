import fs from 'node:fs/promises'
import path from 'node:path'
import { parseWslUncPath } from '../../../../shared/file-access/wsl-paths'
import { gitExecFileAsync } from '../../../git/command-runner/git-exec-file'
import { resolveHeadUpstreamSource } from '../../repositories/head-upstream-source'
import { resolveRemoteTrackingBase } from '../../repositories/remote-tracking-base-resolution'
import type { RemoteTrackingBase } from '../../repositories/runtime-remote-fetch-controller'
import { runRemoteTrackingBaseFetch } from '../../repositories/runtime-remote-tracking-base-fetch'
import type { LocalGitExecOptions } from '../../../git/refs/resolution/repo-default-base-ref'
import {
  persistWorktreeCreationBase,
  trackSameNameRemoteBase
} from '../../../git/worktrees/creation/worktree-add'
import { addMemberWorktreeOrUndo } from './task-folder-member-worktree-add'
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
  // A WSL host's Windows drive never gets a member worktree, whatever the catalog says.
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
    '--untracked-files=normal',
    '--no-renames'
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
  onWarning?: (warning: string) => void
}

/** The refs a member's base name can mean, in the order they are tried. */
export function taskFolderBaseCandidates(ref: string | undefined, remote: string): string[] {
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

/** Fetches a member's base; returns the warning to show if the cached one ends up being used. */
async function refreshMemberBase(
  args: MemberBase,
  base: RemoteTrackingBase,
  options: LocalGitExecOptions
): Promise<string | undefined> {
  assertSafeGitArg(base.remote, 'remote')
  try {
    await runRemoteTrackingBaseFetch(args.repoPath, base, options, 30_000)
    return undefined
  } catch {
    return staleMemberBaseWarning(args, base)
  }
}

function staleMemberBaseWarning(args: MemberBase, base: RemoteTrackingBase): string {
  return `Could not refresh ${base.base} in "${args.memberDisplayName}". Using the cached base, which may be out of date.`
}

/** The refreshed upstream of a member with no named base, unless its HEAD has commits of its own. */
async function refreshedMemberUpstream(args: MemberBase): Promise<string | undefined> {
  const wslDistro = parseWslUncPath(args.repoPath)?.distro
  const options = wslDistro ? { wslDistro } : {}
  try {
    const upstream = await runTaskFolderGit(args.repoPath, [
      'rev-parse',
      '--symbolic-full-name',
      '@{upstream}'
    ])
    const base = await resolveRemoteTrackingBase(args.repoPath, upstream, options)
    if (!base) {
      return undefined
    }
    const source = await resolveHeadUpstreamSource(args.repoPath, base.ref, options)
    const staleWarning = source
      ? await refreshMemberBase(args, { ...base, ...source }, options)
      : staleMemberBaseWarning(args, base)
    await runTaskFolderGit(args.repoPath, ['merge-base', '--is-ancestor', 'HEAD', base.ref])
    if (staleWarning) {
      args.onWarning?.(staleWarning)
    }
    return base.ref
  } catch {
    // No upstream, or local commits it lacks: Git starts from HEAD.
    return undefined
  }
}

async function resolveTaskFolderMemberBaseRef(args: MemberBase): Promise<string | undefined> {
  const rawRemote = args.memberDefaultRemote?.trim()
  const remote = assertSafeGitArg(rawRemote || 'origin', 'remote')
  const expand = (ref: string | undefined): string[] => taskFolderBaseCandidates(ref, remote)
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
      const staleWarning = await refreshMemberBase(args, base, options)
      if (staleWarning) {
        args.onWarning?.(staleWarning)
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

/** Returns the base ref the member's branch started from, if one was named. */
export async function addTaskFolderGitMember(
  args: MemberBase & {
    branchName: string
    checkoutPath: string
  }
): Promise<string | undefined> {
  const branch = assertSafeGitArg(args.branchName, 'branch')
  if (await taskFolderBranchExists(args.repoPath, branch)) {
    throw new Error(
      `Branch "${branch}" already exists in "${args.memberDisplayName}". Choose a different branch name.`
    )
  }
  const base = await resolveTaskFolderMemberBaseRef(args)
  const upstream = !base && args.refreshRemoteBase ? await refreshedMemberUpstream(args) : undefined
  const startPoint = base ?? upstream
  await addMemberWorktreeOrUndo({
    repoPath: args.repoPath,
    checkoutPath: args.checkoutPath,
    branch,
    startPoint
  })
  const wslDistro = parseWslUncPath(args.checkoutPath)?.distro
  const options = wslDistro ? { wslDistro } : {}
  if (upstream) {
    // The source repo's HEAD may lack these commits; branch cleanup needs a ref that has them.
    await persistWorktreeCreationBase(args.checkoutPath, branch, upstream, options)
  }
  if (base?.startsWith('refs/remotes/')) {
    const remoteTrackingBase = await resolveRemoteTrackingBase(args.repoPath, base, options)
    await trackSameNameRemoteBase(
      args.checkoutPath,
      branch,
      base.slice('refs/remotes/'.length),
      base,
      { ...options, remoteTrackingBase: remoteTrackingBase ?? undefined }
    )
  }
  return base
}
