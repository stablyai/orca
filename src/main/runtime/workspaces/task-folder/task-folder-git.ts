import { parseWslUncPath } from '../../../../shared/file-access/wsl-paths'
import { gitExecFileAsync } from '../../../git/command-runner/git-exec-file'
import { resolveRemoteTrackingBase } from '../../repositories/remote-tracking-base-resolution'
import { RuntimeRemoteFetchController } from '../../repositories/runtime-remote-fetch-controller'
import { runRemoteTrackingBaseFetch } from '../../repositories/runtime-remote-tracking-base-fetch'
import {
  persistWorktreeCreationBase,
  trackSameNameRemoteBase
} from '../../../git/worktrees/creation/worktree-add'
import { refuseWslHostWindowsDrivePath } from '../../terminal/launch/wsl-host-windows-drive-guard'
import { getErrorCode } from '../../../git/worktrees/worktree-operation-options'
import { getLocalWorktreePathAccess } from '../../../workspaces/removal/local-worktree-filesystem'
import { isWorktreePathMissing } from '../../../workspaces/removal/worktree-removal-safety'
import type { GitRollback, TaskFolderRollbackItem } from './task-folder-rollback'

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

export async function isTaskFolderGitDirty(
  checkoutPath: string,
  includeIgnored = false
): Promise<boolean> {
  const status = await runTaskFolderGit(checkoutPath, [
    'status',
    '--porcelain',
    '--untracked-files=normal',
    ...(includeIgnored ? ['--ignored', '--ignore-submodules=none'] : [])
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

type MemberStart = { ref: string; oid?: string }

const memberFetches = new RuntimeRemoteFetchController()

// Only advance the new checkout. A sibling can switch to a local base during a fetch.
async function inferRefreshedStart(args: MemberBase): Promise<MemberStart | undefined> {
  const { repoPath } = args
  const head = await runTaskFolderGit(repoPath, ['symbolic-ref', '--quiet', 'HEAD'])
  const upstream = await runTaskFolderGit(repoPath, ['for-each-ref', '--format=%(upstream)', head])
  let ref = upstream
  if (!ref) {
    const fallback = head.replace(/^refs\/heads\//, '')
    const originHead = await runTaskFolderGit(repoPath, [
      'symbolic-ref',
      '--quiet',
      'refs/remotes/origin/HEAD'
    ]).catch(() => '')
    ref = `refs/remotes/origin/${fallback}`
    if (originHead ? ref !== originHead : !['main', 'master'].includes(fallback)) {
      return undefined
    }
    await runTaskFolderGit(repoPath, ['show-ref', '--verify', '--quiet', ref])
  }
  const wslDistro = parseWslUncPath(repoPath)?.distro
  const options = wslDistro ? { wslDistro } : {}
  const base = await resolveRemoteTrackingBase(repoPath, ref, options)
  if (!base || base.branch === 'HEAD') {
    return undefined
  }
  assertSafeGitArg(base.remote, 'remote')
  if (!(await memberFetches.getOrStartRemoteTrackingBaseRefresh(repoPath, base, options)).ok) {
    args.onWarning?.(
      `Could not refresh ${base.base} in "${args.memberDisplayName}". Using the local checkout.`
    )
    return undefined
  }
  const oid = await runTaskFolderGit(repoPath, ['rev-parse', '--verify', `${base.ref}^{commit}`])
  await runTaskFolderGit(repoPath, ['merge-base', '--is-ancestor', 'HEAD', oid])
  return (await isTaskFolderGitDirty(repoPath)) ? undefined : { ref: base.ref, oid }
}

export async function resolveTaskFolderMemberBaseRef(
  args: MemberBase
): Promise<MemberStart | undefined> {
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
  if (args.refreshRemoteBase && !candidates.length && !args.requestedBaseBranch?.trim()) {
    return inferRefreshedStart(args).catch(() => undefined)
  }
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
      } catch {
        args.onWarning?.(
          `Could not refresh ${base.base} in "${args.memberDisplayName}". Using the cached base, which may be out of date.`
        )
      }
      return { ref: base.ref }
    }
    return { ref: candidate }
  }
  const required = override || projectBase
  if (required) {
    throw new Error(
      `Base branch "${required}" was not found in project member "${args.memberDisplayName}"`
    )
  }
  return undefined
}

// A symbolic HEAD can move to another branch after creation. Persist its target instead.
export async function taskFolderCreationBase(
  repoPath: string,
  requested = 'HEAD'
): Promise<string | undefined> {
  const resolve = (flags: string[], rev: string) =>
    runTaskFolderGit(repoPath, ['rev-parse', '--verify', ...flags, '--end-of-options', rev]).catch(
      () => undefined
    )
  const ref = await resolve(['--symbolic-full-name'], requested)
  return ref?.startsWith('refs/') ? ref : resolve([], `${requested}^{commit}`)
}

export async function addTaskFolderGitMember(
  args: MemberBase & {
    branchName: string
    checkoutPath: string
    rollbacks: TaskFolderRollbackItem[]
  }
): Promise<string | undefined> {
  const branch = assertSafeGitArg(args.branchName, 'branch')
  if (await taskFolderBranchExists(args.repoPath, branch)) {
    throw new Error(
      `Branch "${branch}" already exists in "${args.memberDisplayName}". Choose a different branch name.`
    )
  }
  const requested = await resolveTaskFolderMemberBaseRef(args)
  const start = requested?.oid
    ? requested.ref
    : await taskFolderCreationBase(args.repoPath, requested?.ref)
  const base = requested?.oid ?? start ?? requested?.ref
  const distro = parseWslUncPath(args.repoPath)?.distro
  const options = distro ? { wslDistro: distro } : {}
  const { statPath } = getLocalWorktreePathAccess(options, args.checkoutPath)
  if (!(await isWorktreePathMissing(args.checkoutPath, statPath))) {
    throw new Error(`Task folder checkout path is already in use: ${args.checkoutPath}`)
  }
  const rollback: GitRollback = {
    kind: 'git',
    sourcePath: args.repoPath,
    checkoutPath: args.checkoutPath,
    createdBranch: branch,
    base
  }
  try {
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
  } catch (error) {
    const code = getErrorCode(error)
    // Exit 255 can be a branch collision or a hook failure after Git checked out HEAD.
    const stdout =
      error && typeof error === 'object' && 'stdout' in error ? String(error.stdout) : ''
    const checkedOut = /^HEAD is now at ([a-f0-9]+)\b/m.exec(stdout)?.[1]
    if (code && (code !== '255' || checkedOut)) {
      args.rollbacks.push({ ...rollback, failedAddCode: code, checkedOut })
    }
    throw error
  }
  args.rollbacks.push(rollback)
  // Only a named base can prove another ref retains this commit during cleanup.
  if (start?.startsWith('refs/')) {
    await persistWorktreeCreationBase(args.checkoutPath, branch, start, options)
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
  return start
}
