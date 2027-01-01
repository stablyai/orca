import type { Bot } from '#shared/bot-types'
import type { BotGroup } from '#shared/bots/groups/bot-group'
import { botGroupHostMemberBots } from '#shared/bots/groups/bot-group-roster'
import {
  LOCAL_EXECUTION_HOST_ID,
  getRepoExecutionHostId,
  parseExecutionHostId,
  toRuntimeExecutionHostId,
  toSshExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import type { Project, ProjectHostSetup } from '#shared/project/project-types'
import type { Repo } from '#shared/repository/repo-types'
import type { ActiveRightSidebarTab } from '#shared/ui-chrome/ui-chrome-types'
import { folderWorkspaceKey, parseWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import type { DetectedWorktreeListResult, Worktree } from '#shared/worktree/types'
import { workspaceFileRoot } from '@/lib/files/search/workspace-file-root'

type CatalogBot = Pick<Bot, 'id' | 'projectId'> & { hostId?: ExecutionHostId }

export type BotGroupWorkspaceLinkSource = Pick<
  BotGroup,
  'id' | 'folderWorkspaceId' | 'members' | 'replyMode'
> & {
  hostId?: ExecutionHostId
  projectId?: string | null
  workspaceId?: string | null
  worktreeId?: string | null
}

export type BotGroupLinkedWorkspaceCandidate = {
  worktreeId: string
  worktreePath: string
  hostId: ExecutionHostId
  runtimeEnvironmentId: string | null
  connectionId: string | null
  projectId: string | null
  projectName: string | null
  label: string
  repoId: string | null
  isMainWorktree: boolean
}

type BotGroupLinkedWorkspaceUnavailableReason = 'no-linked-project' | 'workspace-unavailable'

export type BotGroupLinkedWorkspaceResolution =
  | {
      status: 'resolved'
      selected: BotGroupLinkedWorkspaceCandidate
      candidates: readonly BotGroupLinkedWorkspaceCandidate[]
      projectName: string | null
    }
  | {
      status: 'unavailable'
      reason: BotGroupLinkedWorkspaceUnavailableReason
      projectName: string | null
      candidates: readonly []
    }

type WorktreeLike = Worktree | DetectedWorktreeListResult['worktrees'][number]

type ResolveBotGroupLinkedWorkspaceInput = {
  group: BotGroupWorkspaceLinkSource | null | undefined
  bots: readonly CatalogBot[]
  projects: readonly Project[]
  projectHostSetups: readonly ProjectHostSetup[]
  repos: readonly Repo[]
  worktreeBuckets: Readonly<Record<string, readonly Worktree[] | undefined>>
  detectedWorktreeBuckets: Readonly<Record<string, DetectedWorktreeListResult | undefined>>
  folders: readonly FolderWorkspace[]
  selectedWorkspaceKey?: string | null
  selectedWorktreeId?: string | null
}

/** Composite host-qualified key so twin worktree or folder IDs on distinct hosts stay distinct. */
export function botGroupWorkspaceCandidateKey(
  candidate: Pick<BotGroupLinkedWorkspaceCandidate, 'hostId' | 'worktreeId'>
): string {
  return `${candidate.hostId}\0${candidate.worktreeId}`
}

type ProjectLinkRef = {
  projectId: string
  hostId: ExecutionHostId
}

const UNAVAILABLE_SETUP_STATES = new Set(['not-set-up', 'error', 'unsupported'])

function isHostAllowedForScope(
  candidateHostId: ExecutionHostId,
  scopeHostId: ExecutionHostId
): boolean {
  if (candidateHostId === scopeHostId) {
    return true
  }
  return (
    scopeHostId === LOCAL_EXECUTION_HOST_ID && parseExecutionHostId(candidateHostId)?.kind === 'ssh'
  )
}

function hostTransportFields(hostId: ExecutionHostId): {
  runtimeEnvironmentId: string | null
  connectionId: string | null
} {
  const parsed = parseExecutionHostId(hostId)
  return {
    runtimeEnvironmentId: parsed?.kind === 'runtime' ? parsed.environmentId : null,
    connectionId: parsed?.kind === 'ssh' ? parsed.targetId : null
  }
}

function folderExecutionHostId(folder: FolderWorkspace): ExecutionHostId {
  if (folder.executionHostId) {
    return folder.executionHostId
  }
  return folder.connectionId ? toSshExecutionHostId(folder.connectionId) : LOCAL_EXECUTION_HOST_ID
}

function worktreeExecutionHostId(worktree: WorktreeLike, repo: Repo | undefined): ExecutionHostId {
  if (worktree.runtimeOwnerEnvironmentId) {
    return toRuntimeExecutionHostId(worktree.runtimeOwnerEnvironmentId)
  }
  if (worktree.hostId) {
    return worktree.hostId
  }
  return repo ? getRepoExecutionHostId(repo) : LOCAL_EXECUTION_HOST_ID
}

function isEligibleWorktree(worktree: WorktreeLike): boolean {
  if (worktree.isBare || worktree.isArchived || worktree.prunable || worktree.removing) {
    return false
  }
  const root = workspaceFileRoot(worktree)
  return Boolean(root && root.trim().length > 0)
}

function buildWorktreeLabel(worktree: WorktreeLike, repo: Repo | undefined, root: string): string {
  const repoName = repo?.displayName.trim() ?? ''
  const wtName = worktree.displayName.trim()
  if (repoName && wtName && wtName !== repoName && wtName !== worktree.id) {
    return `${repoName} · ${wtName}`
  }
  return repoName || wtName || root
}

function candidateFromWorktree(
  worktree: WorktreeLike,
  repo: Repo | undefined,
  project: Project | null
): BotGroupLinkedWorkspaceCandidate | null {
  if (!isEligibleWorktree(worktree)) {
    return null
  }
  const root = workspaceFileRoot(worktree)
  if (!root) {
    return null
  }
  const hostId = worktreeExecutionHostId(worktree, repo)
  return {
    worktreeId: worktree.id,
    worktreePath: root,
    hostId,
    ...hostTransportFields(hostId),
    projectId: project?.id ?? worktree.projectId ?? null,
    projectName: project?.displayName ?? null,
    label: buildWorktreeLabel(worktree, repo, root),
    repoId: worktree.repoId,
    isMainWorktree: worktree.isMainWorktree
  }
}

function candidateFromFolder(
  folder: FolderWorkspace,
  project: Project | null
): BotGroupLinkedWorkspaceCandidate | null {
  const root = folder.folderPath.trim()
  if (folder.isArchived || !root) {
    return null
  }
  const hostId = folderExecutionHostId(folder)
  return {
    worktreeId: folderWorkspaceKey(folder.id),
    worktreePath: root,
    hostId,
    ...hostTransportFields(hostId),
    projectId: project?.id ?? folder.projectId ?? null,
    projectName: project?.displayName ?? null,
    label: folder.name.trim() || root,
    repoId: null,
    isMainWorktree: true
  }
}

function groupReposById(repos: readonly Repo[]): Map<string, Repo[]> {
  const byId = new Map<string, Repo[]>()
  for (const repo of repos) {
    const existing = byId.get(repo.id)
    if (existing) {
      existing.push(repo)
    } else {
      byId.set(repo.id, [repo])
    }
  }
  return byId
}

function explicitWorktreeHostId(worktree: WorktreeLike): ExecutionHostId | undefined {
  if (worktree.runtimeOwnerEnvironmentId) {
    return toRuntimeExecutionHostId(worktree.runtimeOwnerEnvironmentId)
  }
  return worktree.hostId
}

function findMatchingRepoForWorktree(
  worktree: WorktreeLike,
  reposById: ReadonlyMap<string, readonly Repo[]>,
  scopeHostId: ExecutionHostId
): Repo | undefined {
  const matching = reposById.get(worktree.repoId) ?? []
  const explicitHostId = explicitWorktreeHostId(worktree)
  if (explicitHostId) {
    return matching.find((repo) => getRepoExecutionHostId(repo) === explicitHostId)
  }
  // Unstamped rows in a bucket with a local repo belong to local rather than a same-id remote repo.
  const localOwner = matching.find(
    (repo) => getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID
  )
  if (localOwner) {
    return localOwner
  }
  const allowed = matching.filter((repo) =>
    isHostAllowedForScope(getRepoExecutionHostId(repo), scopeHostId)
  )
  return (
    allowed.find((repo) => getRepoExecutionHostId(repo) === scopeHostId) ??
    allowed[0] ??
    matching[0]
  )
}

function findDirectWorkspaceCandidate(
  directId: string,
  groupHostId: ExecutionHostId,
  input: ResolveBotGroupLinkedWorkspaceInput
): BotGroupLinkedWorkspaceCandidate | null {
  const parsedScope = parseWorkspaceKey(directId)
  if (parsedScope?.type === 'folder') {
    const folder = input.folders.find(
      (entry) =>
        entry.id === parsedScope.folderWorkspaceId &&
        isHostAllowedForScope(folderExecutionHostId(entry), groupHostId)
    )
    if (!folder) {
      return null
    }
    const project = folder.projectId
      ? (input.projects.find((entry) => entry.id === folder.projectId) ?? null)
      : null
    return candidateFromFolder(folder, project)
  }

  const reposById = groupReposById(input.repos)
  const buckets = [
    ...Object.values(input.worktreeBuckets).flatMap((rows) => rows ?? []),
    ...Object.values(input.detectedWorktreeBuckets).flatMap((result) => result?.worktrees ?? [])
  ]
  const match = buckets.find((entry) => {
    if (entry.id !== directId) {
      return false
    }
    const repo = findMatchingRepoForWorktree(entry, reposById, groupHostId)
    return isHostAllowedForScope(worktreeExecutionHostId(entry, repo), groupHostId)
  })
  if (!match) {
    return null
  }
  const repo = findMatchingRepoForWorktree(match, reposById, groupHostId)
  const project = match.projectId
    ? (input.projects.find((entry) => entry.id === match.projectId) ?? null)
    : null
  return candidateFromWorktree(match, repo, project)
}

function collectGroupProjectLinks(
  group: BotGroupWorkspaceLinkSource,
  groupHostId: ExecutionHostId,
  bots: readonly CatalogBot[],
  folders: readonly FolderWorkspace[]
): ProjectLinkRef[] {
  const links: ProjectLinkRef[] = []
  const seen = new Set<string>()
  const push = (projectId: string | null | undefined, hostId: ExecutionHostId): void => {
    const trimmed = projectId?.trim()
    if (!trimmed) {
      return
    }
    const key = `${hostId}\0${trimmed}`
    if (seen.has(key)) {
      return
    }
    seen.add(key)
    links.push({ projectId: trimmed, hostId })
  }

  push(group.projectId, groupHostId)
  const homeFolder = folders.find(
    (entry) => entry.id === group.folderWorkspaceId && folderExecutionHostId(entry) === groupHostId
  )
  push(homeFolder?.projectId, groupHostId)

  const hostMembers = botGroupHostMemberBots(group, bots)
  if (group.replyMode.kind === 'bot') {
    const defaultBotId = group.replyMode.botId
    const defaultMember = hostMembers.find((bot) => bot.id === defaultBotId)
    push(defaultMember?.projectId, groupHostId)
  }
  for (const member of hostMembers) {
    push(member.projectId, groupHostId)
  }
  return links
}

function collectProjectRepoIds(
  project: Project,
  projectHostSetups: readonly ProjectHostSetup[],
  repos: readonly Repo[]
): string[] {
  const repoIds: string[] = []
  const seen = new Set<string>()
  const add = (id: string | undefined): void => {
    const trimmed = id?.trim()
    if (trimmed && !seen.has(trimmed)) {
      seen.add(trimmed)
      repoIds.push(trimmed)
    }
  }
  for (const member of project.members ?? []) {
    add(member.repoId)
  }
  for (const repoId of project.sourceRepoIds) {
    add(repoId)
  }
  for (const setup of projectHostSetups) {
    if (setup.projectId === project.id && !UNAVAILABLE_SETUP_STATES.has(setup.setupState)) {
      add(setup.repoId)
    }
  }
  for (const repo of repos) {
    if (repo.linkedFolderProjectId === project.id) {
      add(repo.id)
    }
  }
  return repoIds
}

function sortWorktreesWithinRepo(worktrees: readonly WorktreeLike[]): WorktreeLike[] {
  return [...worktrees].sort((left, right) => {
    if (left.isMainWorktree !== right.isMainWorktree) {
      return left.isMainWorktree ? -1 : 1
    }
    if (left.lastActivityAt !== right.lastActivityAt) {
      return right.lastActivityAt - left.lastActivityAt
    }
    return left.id.localeCompare(right.id)
  })
}

function collectProjectCandidates(
  project: Project,
  scopeHostId: ExecutionHostId,
  groupHomeFolderId: string,
  input: ResolveBotGroupLinkedWorkspaceInput
): BotGroupLinkedWorkspaceCandidate[] {
  const reposById = groupReposById(input.repos)
  const matchedRepos = collectProjectRepoIds(project, input.projectHostSetups, input.repos)
    .flatMap((id) => reposById.get(id) ?? [])
    .filter((repo) => isHostAllowedForScope(getRepoExecutionHostId(repo), scopeHostId))
    .sort((left, right) => {
      const leftExact = getRepoExecutionHostId(left) === scopeHostId ? 0 : 1
      const rightExact = getRepoExecutionHostId(right) === scopeHostId ? 0 : 1
      return leftExact - rightExact
    })

  const candidates: BotGroupLinkedWorkspaceCandidate[] = []
  for (const repo of matchedRepos) {
    const repoHostId = getRepoExecutionHostId(repo)
    const known = input.worktreeBuckets[repo.id] ?? []
    const detected = input.detectedWorktreeBuckets[repo.id]?.worktrees ?? []
    const combined = sortWorktreesWithinRepo([...known, ...detected])
    for (const worktree of combined) {
      const explicitHost = explicitWorktreeHostId(worktree)
      const unstampedRowBelongsToLocal =
        !explicitHost &&
        repoHostId !== LOCAL_EXECUTION_HOST_ID &&
        (reposById.get(repo.id) ?? []).some(
          (owner) => getRepoExecutionHostId(owner) === LOCAL_EXECUTION_HOST_ID
        )
      if (unstampedRowBelongsToLocal) {
        continue
      }
      if (
        explicitHost &&
        explicitHost !== repoHostId &&
        matchedRepos.some(
          (other) => other.id === repo.id && getRepoExecutionHostId(other) === explicitHost
        )
      ) {
        continue
      }
      const hostId = worktreeExecutionHostId(worktree, repo)
      if (!isHostAllowedForScope(hostId, scopeHostId)) {
        continue
      }
      const candidate = candidateFromWorktree(worktree, repo, project)
      if (candidate) {
        candidates.push(candidate)
      }
    }
  }

  for (const folder of input.folders) {
    if (folder.projectId !== project.id || folder.id === groupHomeFolderId) {
      continue
    }
    if (!isHostAllowedForScope(folderExecutionHostId(folder), scopeHostId)) {
      continue
    }
    const candidate = candidateFromFolder(folder, project)
    if (candidate) {
      candidates.push(candidate)
    }
  }
  return candidates
}

/** Resolves a bot group's linked project workspace(s) strictly within the owning host scope. */
export function resolveBotGroupLinkedWorkspace(
  input: ResolveBotGroupLinkedWorkspaceInput
): BotGroupLinkedWorkspaceResolution {
  const { group } = input
  if (!group) {
    return { status: 'unavailable', reason: 'no-linked-project', projectName: null, candidates: [] }
  }
  const groupHostId = group.hostId ?? LOCAL_EXECUTION_HOST_ID
  const selfHomeKey = folderWorkspaceKey(group.folderWorkspaceId)
  const rawDirectId = (group.worktreeId ?? group.workspaceId)?.trim() || null
  const directId = rawDirectId && rawDirectId !== selfHomeKey ? rawDirectId : null

  const candidates: BotGroupLinkedWorkspaceCandidate[] = []
  const seenKeys = new Set<string>()
  const addCandidate = (candidate: BotGroupLinkedWorkspaceCandidate | null): void => {
    if (!candidate || candidate.worktreeId === selfHomeKey) {
      return
    }
    const key = botGroupWorkspaceCandidateKey(candidate)
    if (seenKeys.has(key)) {
      return
    }
    seenKeys.add(key)
    candidates.push(candidate)
  }

  if (directId) {
    addCandidate(findDirectWorkspaceCandidate(directId, groupHostId, input))
  }

  const projectLinks = collectGroupProjectLinks(group, groupHostId, input.bots, input.folders)
  let primaryProjectName: string | null = null
  for (const link of projectLinks) {
    const project = input.projects.find((entry) => entry.id === link.projectId) ?? null
    if (!project) {
      continue
    }
    primaryProjectName ??= project.displayName
    for (const candidate of collectProjectCandidates(
      project,
      link.hostId,
      group.folderWorkspaceId,
      input
    )) {
      addCandidate(candidate)
    }
  }

  if (candidates.length === 0) {
    const hasLinkedTarget = Boolean(directId) || projectLinks.length > 0
    return {
      status: 'unavailable',
      reason: hasLinkedTarget ? 'workspace-unavailable' : 'no-linked-project',
      projectName: primaryProjectName,
      candidates: []
    }
  }

  const selected =
    (input.selectedWorkspaceKey
      ? candidates.find(
          (candidate) => botGroupWorkspaceCandidateKey(candidate) === input.selectedWorkspaceKey
        )
      : input.selectedWorktreeId
        ? candidates.find((candidate) => candidate.worktreeId === input.selectedWorktreeId)
        : undefined) ?? candidates[0]

  return {
    status: 'resolved',
    selected,
    candidates,
    projectName: selected.projectName ?? primaryProjectName
  }
}

type BotGroupFilesPanelToggleState = {
  rightSidebarOpen: boolean
  rightSidebarEffectiveTab: ActiveRightSidebarTab | null
  rightSidebarTab: ActiveRightSidebarTab
}

/** Whether the right sidebar is currently showing the Files explorer for the active page. */
export function isBotGroupFilesPanelOpen(state: BotGroupFilesPanelToggleState): boolean {
  if (!state.rightSidebarOpen) {
    return false
  }
  return (state.rightSidebarEffectiveTab ?? state.rightSidebarTab) === 'explorer'
}

/** Next action when clicking the Bot group header Files toggle button. */
export function getNextBotGroupFilesToggleAction(
  state: BotGroupFilesPanelToggleState
): 'close' | 'open-explorer' {
  return isBotGroupFilesPanelOpen(state) ? 'close' : 'open-explorer'
}
