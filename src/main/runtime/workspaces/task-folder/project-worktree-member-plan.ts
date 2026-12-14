import { selectTaskMembers } from './select-task-members'
import { getRepoExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'
import { isFolderRepo } from '../../../../shared/repository/repo-kind'
import type { Store } from '../../../persistence/loading-store/store'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { CreateWorktreeArgs } from '../../../../shared/worktree/create-types'
import type {
  TaskFolderMemberMode,
  TaskFolderMemberModes
} from '../../../../shared/project/task-folder/task-folder-types'

export type ResolvedWorktreeMember = {
  memberId: string
  displayName: string
  kind: 'git' | 'folder'
  mode?: TaskFolderMemberMode
  sourcePath: string
  repoId?: string
  defaultRemote?: string
  defaultBaseBranch?: string
  segment: string
}

export type ProjectMultiMemberWorktreePlan = {
  projectId: string
  anchor: ResolvedWorktreeMember
  companions: ResolvedWorktreeMember[]
}

function sanitizeSegment(name: string, fallback: string): string {
  const cleaned = name
    .trim()
    .replaceAll(/[\\/]+/g, '-')
    .replaceAll(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^\.+/, '')
    .replace(/^-+|-+$/g, '')
  return !cleaned || cleaned === '.git' ? fallback : cleaned
}

function assignUniqueSegments(
  members: Omit<ResolvedWorktreeMember, 'segment'>[]
): ResolvedWorktreeMember[] {
  const used = new Set<string>()
  return members.map((member, index) => {
    const base = sanitizeSegment(member.displayName, `member-${index + 1}`)
    let candidate = base
    let suffix = 2
    while (used.has(candidate.toLowerCase())) {
      candidate = `${base}-${suffix}`
      suffix += 1
    }
    used.add(candidate.toLowerCase())
    return { ...member, segment: candidate }
  })
}

type ProjectMemberStore = {
  getProjects?: Store['getProjects']
  getProjectHostSetups?: Store['getProjectHostSetups']
  getRepos?: Store['getRepos']
  getRepo: Store['getRepo']
}

export function resolveProjectPrimaryMembersForWorktree(
  store: ProjectMemberStore,
  repo: Repo,
  {
    memberModes,
    selectedGitMemberIds
  }: { memberModes?: TaskFolderMemberModes; selectedGitMemberIds?: readonly string[] } = {}
): ProjectMultiMemberWorktreePlan | null {
  const anchorHostId = getRepoExecutionHostId(repo)
  const setup = store
    .getProjectHostSetups?.()
    .find((entry) => entry.repoId === repo.id && (!entry.hostId || entry.hostId === anchorHostId))
  const project = setup && store.getProjects?.().find((entry) => entry.id === setup.projectId)
  const members = selectTaskMembers(repo, project?.members, selectedGitMemberIds, memberModes)
  const folderAnchor = isFolderRepo(repo)
  if (!project || !members || (!folderAnchor && members.length <= 1 && !selectedGitMemberIds)) {
    if (memberModes) {
      throw new Error('Repository selection requires a multi-repo project.')
    }
    return null
  }
  if (folderAnchor && !members.some((member) => member.kind === 'git')) {
    return null
  }

  const resolved: Omit<ResolvedWorktreeMember, 'segment'>[] = []
  let anchorIndex = -1

  const normalizedRepoPath = normalizeRuntimePathForComparison(repo.path)
  for (const member of members) {
    if (
      member.kind === 'git' &&
      memberModes?.[member.id] === 'exclude' &&
      member.repoId !== repo.id &&
      !(
        member.sourcePath &&
        normalizeRuntimePathForComparison(member.sourcePath) === normalizedRepoPath
      )
    ) {
      continue
    }
    const linkedRepo = member.repoId
      ? (store
          .getRepos?.()
          .find(
            (candidate) =>
              candidate.id === member.repoId && getRepoExecutionHostId(candidate) === anchorHostId
          ) ?? store.getRepo(member.repoId))
      : undefined
    if (member.repoId && !linkedRepo) {
      throw new Error(
        `Project member "${member.displayName}" (${member.repoId}) is not registered on this host`
      )
    }
    if (linkedRepo && getRepoExecutionHostId(linkedRepo) !== anchorHostId) {
      throw new Error(
        `Project member "${member.displayName}" belongs to a different host than "${repo.displayName}"`
      )
    }
    if (!linkedRepo && member.sourcePath && member.sourceHostId !== anchorHostId) {
      throw new Error(
        `Project member "${member.displayName}" is a disk path not bound to this host`
      )
    }
    const sourcePath = linkedRepo ? linkedRepo.path : member.sourcePath
    if (!sourcePath) {
      throw new Error(`Project member "${member.displayName}" could not be resolved on this host`)
    }
    const isAnchor =
      member.repoId === repo.id ||
      normalizeRuntimePathForComparison(sourcePath) === normalizedRepoPath
    if (isAnchor && anchorIndex === -1) {
      anchorIndex = resolved.length
    }
    const memberDefaultBase = member.defaultBaseBranch ?? linkedRepo?.worktreeBaseRef
    resolved.push({
      memberId: member.id,
      displayName: member.displayName,
      kind: member.kind,
      ...(member.kind === 'git' && memberModes?.[member.id]
        ? { mode: memberModes[member.id] }
        : {}),
      sourcePath,
      ...(member.repoId ? { repoId: member.repoId } : {}),
      ...(member.defaultRemote ? { defaultRemote: member.defaultRemote } : {}),
      ...(memberDefaultBase ? { defaultBaseBranch: memberDefaultBase } : {})
    })
  }

  if (anchorIndex === -1) {
    anchorIndex = 0
    resolved.unshift({
      memberId: repo.id,
      displayName: repo.displayName,
      kind: folderAnchor ? 'folder' : 'git',
      sourcePath: repo.path,
      repoId: repo.id
    })
  }

  const withSegments = assignUniqueSegments(resolved)
  const anchor = withSegments[anchorIndex]
  const companions = withSegments.filter((_, idx) => idx !== anchorIndex)
  if (
    memberModes &&
    !withSegments.some(
      (member) => member.kind === 'git' && member.mode !== 'reference' && member.mode !== 'exclude'
    )
  ) {
    throw new Error('Select at least one project repository for development.')
  }
  if (companions.length === 0 && !selectedGitMemberIds && !memberModes) {
    return null
  }
  if (folderAnchor && !companions.some((companion) => companion.kind === 'git')) {
    return null
  }

  return { projectId: project.id, anchor, companions }
}

export function shouldCreateFolderWorkspace(
  store: ProjectMemberStore,
  repo: Repo,
  request: Pick<
    CreateWorktreeArgs,
    'memberModes' | 'selectedGitMemberIds' | 'branchIntent' | 'sparseCheckout' | 'pushTarget'
  >
): boolean {
  if (isFolderRepo(repo)) {
    return true
  }
  if (!request.memberModes) {
    return false
  }
  const plan = resolveProjectPrimaryMembersForWorktree(store, repo, request)
  const skip = plan?.anchor.mode === 'reference' || plan?.anchor.mode === 'exclude'
  if (
    skip &&
    (request.branchIntent === 'create-exact' ||
      request.branchIntent?.startsWith('open-existing') ||
      request.sparseCheckout ||
      request.pushTarget)
  ) {
    throw new Error('Set the Git anchor to Develop to use its checkout options.')
  }
  return skip
}
