import {
  LOCAL_EXECUTION_HOST_ID,
  getRepoExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { isSafeGitRefName } from '../../../../shared/git/status/git-status-upstream-ref'
import { getDefaultBaseRefAsync } from '../../../git/refs/resolution/repo-default-base-ref'
import { branchRefLabel } from '../../../../shared/git/refs/branch-ref-label'
import { parseWslUncPath } from '../../../../shared/file-access/wsl-paths'
import { searchBaseRefDetails } from '../../../git/refs/resolution/repo-base-ref-search'
import { blockedWslDistroForPath } from '../../../wsl/filesystem/wsl-unc-access-gate'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import {
  resolveProjectPrimaryMembersForWorktree,
  type ProjectMultiMemberWorktreePlan,
  type ResolvedWorktreeMember
} from './project-worktree-companion-members'
import {
  resolveTaskFolderMemberBaseRef,
  runTaskFolderGit,
  taskFolderAnchorBases,
  assertSafeGitArg
} from './task-folder-git'

async function verifyOverride(
  plan: ProjectMultiMemberWorktreePlan,
  member: ResolvedWorktreeMember,
  ref: string
): Promise<void> {
  if (member === plan.anchor) {
    const { anchorOverrideBase } = taskFolderAnchorBases(member, { [member.memberId]: ref })
    const base = assertSafeGitArg(anchorOverrideBase ?? '', 'base')
    try {
      await runTaskFolderGit(member.sourcePath, [
        'rev-parse',
        '--verify',
        '--quiet',
        '--end-of-options',
        `${base}^{commit}`
      ])
    } catch {
      throw new Error(
        `Base branch "${ref}" was not found in project member "${member.displayName}"`
      )
    }
    return
  }
  await resolveTaskFolderMemberBaseRef({
    repoPath: member.sourcePath,
    memberDisplayName: member.displayName,
    memberDefaultRemote: member.defaultRemote,
    memberOverrideBase: ref
  })
}

// A later rollback cannot undo post-checkout hooks run in earlier repositories.
export async function preflightMemberOverrides(
  plan: ProjectMultiMemberWorktreePlan | null,
  overrides: Record<string, string> | undefined
): Promise<void> {
  if (!overrides) {
    return
  }
  const members = plan && [plan.anchor, ...plan.companions]
  for (const [id, ref] of Object.entries(overrides)) {
    if (!ref.trim()) {
      continue
    }
    const member = members?.find((entry) => entry.memberId === id && entry.kind === 'git')
    if (!plan || !member) {
      throw new Error('The project repositories changed. Choose your base branches again.')
    }
    await verifyOverride(plan, member, ref.trim())
  }
}

export async function searchMemberBaseRefs(
  store: RuntimeStore,
  args: { repoId: string; memberId: string; query: string }
): Promise<{ refs: string[]; valid: boolean; defaultRef: string | null }> {
  const repo = store
    .getRepos()
    .find(
      (entry) =>
        entry.id === args.repoId && getRepoExecutionHostId(entry) === LOCAL_EXECUTION_HOST_ID
    )
  const plan = repo && resolveProjectPrimaryMembersForWorktree(store, repo)
  const member =
    plan &&
    [plan.anchor, ...plan.companions].find(
      (entry) => entry.memberId === args.memberId && entry.kind === 'git'
    )
  if (!plan || !member) {
    throw new Error('Repository unavailable on this host.')
  }
  const path = member.sourcePath
  const wslDistro = parseWslUncPath(path)?.distro
  if (await blockedWslDistroForPath(path, wslDistro)) {
    throw new Error('The selected WSL distribution is not running.')
  }
  const query = args.query.trim()
  const options = wslDistro ? { wslDistro } : {}
  async function readDefault(
    entry: ResolvedWorktreeMember,
    anchor: boolean
  ): Promise<string | null> {
    if (anchor) {
      return (
        taskFolderAnchorBases(entry, undefined).anchorDefaultBase ??
        getDefaultBaseRefAsync(path, options)
      )
    }
    if (entry.defaultBaseBranch || entry.defaultRemote) {
      return (
        (
          await resolveTaskFolderMemberBaseRef({
            repoPath: path,
            memberDisplayName: entry.displayName,
            memberDefaultBase: entry.defaultBaseBranch,
            memberDefaultRemote: entry.defaultRemote
          })
        )?.ref ?? null
      )
    }
    return runTaskFolderGit(path, ['symbolic-ref', '--short', 'HEAD'])
  }
  const [details, valid, defaultRef] = await Promise.all([
    searchBaseRefDetails(path, query, 25, true, options),
    query && isSafeGitRefName(`refs/heads/${query}`)
      ? verifyOverride(plan, member, query).then(
          () => true,
          () => false
        )
      : false,
    !query ? readDefault(member, member === plan.anchor).catch(() => null) : null
  ])
  return {
    refs: details.map((entry) => entry.refName),
    valid,
    defaultRef: defaultRef ? branchRefLabel(defaultRef) : null
  }
}
