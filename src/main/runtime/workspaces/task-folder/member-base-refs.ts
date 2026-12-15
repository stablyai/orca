import { isRepoOnCatalogHost } from '../../../../shared/execution-host/execution-host'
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
): Promise<string | undefined> {
  if (member === plan.anchor) {
    const { anchorOverrideBase } = taskFolderAnchorBases(member, { [member.memberId]: ref })
    const base = assertSafeGitArg(anchorOverrideBase ?? '', 'base')
    const candidates = [base]
    if (base !== ref && isSafeGitRefName(`refs/tags/${ref}`)) {
      candidates.push(`refs/tags/${ref}`)
      if (/^[a-f0-9]{4,64}$/i.test(ref)) {
        candidates.push(ref)
      }
    }
    for (const candidate of candidates) {
      try {
        await runTaskFolderGit(member.sourcePath, [
          'rev-parse',
          '--verify',
          '--quiet',
          '--end-of-options',
          `${candidate}^{commit}`
        ])
        return candidate
      } catch {
        continue
      }
    }
    throw new Error(`Base branch "${ref}" was not found in project member "${member.displayName}"`)
  }
  await resolveTaskFolderMemberBaseRef({
    repoPath: member.sourcePath,
    memberDisplayName: member.displayName,
    memberDefaultRemote: member.defaultRemote,
    memberOverrideBase: ref
  })
  return undefined
}

// A later rollback cannot undo post-checkout hooks run in earlier repositories.
export async function preflightMemberOverrides(
  plan: ProjectMultiMemberWorktreePlan | null,
  overrides: Record<string, string> | undefined
): Promise<ReturnType<typeof taskFolderAnchorBases>> {
  const bases = taskFolderAnchorBases(plan?.anchor, undefined)
  if (!overrides) {
    return bases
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
    const verified = await verifyOverride(plan, member, ref.trim())
    if (member === plan.anchor) {
      bases.anchorOverrideBase = verified
    }
  }
  return bases
}

export async function searchMemberBaseRefs(
  store: RuntimeStore,
  args: { repoId: string; memberId: string; query: string }
): Promise<{ refs: string[]; valid: boolean; defaultRef: string | null }> {
  const repo = store
    .getRepos()
    .find((entry) => entry.id === args.repoId && isRepoOnCatalogHost(entry))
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
