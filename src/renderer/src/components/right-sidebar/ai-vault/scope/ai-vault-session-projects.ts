import { resolveActiveProjectKey } from './ai-vault-project-key'
import { toAiVaultProjectKey } from '../../../../../../shared/ai-vault/scanning/ai-vault-project-key'
import {
  normalizeExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import type { ProjectHostSetupProjection } from '../../../../../../shared/project/host-setup/project-host-setup-projection'
import type { AiVaultSession } from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import {
  aiVaultSessionProjectCwdKey,
  matchAiVaultSessionCwdCandidates
} from '../../../../../../shared/ai-vault/scanning/ai-vault-session-cwd-candidates'
import {
  buildProjectCandidates,
  buildSetupByRepoId,
  type SessionProjectCandidate
} from './ai-vault-session-project-candidates'
import {
  folderGroupKey,
  folderLabel,
  type AiVaultSessionProject
} from '../../../../../../shared/ai-vault/session-display/ai-vault-session-filters'

export type AiVaultProjectContext = {
  activeProjectKey: string | null
  activeRepoId: string | null
  projectLabelByKey: Map<string, string>
  sessionProjectById: Map<string, AiVaultSessionProject>
}

type ProjectResolverArgs = {
  repos: readonly Repo[]
  worktrees: readonly Worktree[]
  projectHostSetupProjection: ProjectHostSetupProjection
  activeRepo: Repo | null
  activeWorktree: Worktree | null
  sessions: readonly AiVaultSession[]
}

export function buildAiVaultProjectContext({
  repos,
  worktrees,
  projectHostSetupProjection,
  activeRepo,
  activeWorktree,
  sessions
}: ProjectResolverArgs): AiVaultProjectContext {
  const setupByRepoId = buildSetupByRepoId(projectHostSetupProjection.setups)

  return {
    activeProjectKey: resolveActiveProjectKey(activeRepo, activeWorktree, setupByRepoId),
    activeRepoId: activeRepo?.id ?? activeWorktree?.repoId ?? null,
    projectLabelByKey: buildProjectLabelByKey(repos, projectHostSetupProjection),
    sessionProjectById: buildAiVaultSessionProjectById({
      repos,
      worktrees,
      projectHostSetupProjection,
      sessions
    })
  }
}

/** Separate attribution from active workspace state so memoized maps survive workspace switches. */
export function buildAiVaultSessionProjectById({
  repos,
  worktrees,
  projectHostSetupProjection,
  sessions
}: Omit<ProjectResolverArgs, 'activeRepo' | 'activeWorktree'>): Map<string, AiVaultSessionProject> {
  const repoById = new Map(repos.map((repo) => [repo.id, repo]))
  const setupByRepoId = buildSetupByRepoId(projectHostSetupProjection.setups)
  const projectLabelByKey = buildProjectLabelByKey(repos, projectHostSetupProjection)
  const candidates = buildProjectCandidates(
    worktrees,
    projectHostSetupProjection,
    repoById,
    setupByRepoId
  )
  const sessionProjectById = new Map<string, AiVaultSessionProject>()
  const projectsByHostAndCwd = new Map<
    ExecutionHostId | null,
    Map<string | null, AiVaultSessionProject>
  >()
  for (const session of sessions) {
    const host = normalizeExecutionHostId(session.executionHostId)
    let projectsByCwd = projectsByHostAndCwd.get(host)
    if (!projectsByCwd) {
      projectsByCwd = new Map()
      projectsByHostAndCwd.set(host, projectsByCwd)
    }
    // Two structured sessions can share a cwd under different workspaces; keep them apart.
    const cwdKey = `${aiVaultSessionProjectCwdKey(session)}::${session.structuredSession?.workspaceId ?? ''}`
    let project = projectsByCwd.get(cwdKey)
    if (!project) {
      project = resolveSessionProject(session, candidates, projectLabelByKey)
      projectsByCwd.set(cwdKey, project)
    }
    sessionProjectById.set(session.id, { ...project })
  }
  return sessionProjectById
}

function buildProjectLabelByKey(
  repos: readonly Repo[],
  projection: ProjectHostSetupProjection
): Map<string, string> {
  const labels = new Map<string, string>()
  const projectLabelById = new Map(
    projection.projects.map((project) => [project.id, project.displayName])
  )

  for (const project of projection.projects) {
    const key = toAiVaultProjectKey(project.id, project.sourceRepoIds[0])
    if (key && !key.startsWith('repo:')) {
      labels.set(key, project.displayName)
    }
  }

  for (const repo of repos) {
    labels.set(`repo:${repo.id}`, repo.displayName)
  }

  for (const setup of projection.setups) {
    const key = toAiVaultProjectKey(setup.projectId, setup.repoId)
    if (key && !labels.has(key)) {
      labels.set(key, projectLabelById.get(setup.projectId) ?? setup.displayName)
    }
  }

  return labels
}

function resolveSessionProject(
  session: AiVaultSession,
  candidates: readonly SessionProjectCandidate[],
  projectLabelByKey: ReadonlyMap<string, string>
): AiVaultSessionProject {
  const cwd = session.cwd
  const sessionHostId = normalizeExecutionHostId(session.executionHostId)
  const workspaceId = session.structuredSession?.workspaceId
  if (workspaceId) {
    // Why the recorded workspace: several workspaces may share one cwd, and an Orca chat knows
    // which one launched it. A removed workspace falls back to the folder, never a cwd twin.
    const owned = candidates.find(
      (candidate) =>
        candidate.worktreeId === workspaceId &&
        (!sessionHostId || candidate.hostKey === sessionHostId)
    )
    return (owned && projectForCandidate(owned, projectLabelByKey)) || folderProject(cwd)
  }
  if (!cwd) {
    return { kind: 'unknown', key: 'unknown', label: '' }
  }

  const matches = matchAiVaultSessionCwdCandidates(session, cwd, candidates, compareCandidates)
  const hostMatches = sessionHostId
    ? matches.filter((candidate) => candidate.hostKey === sessionHostId)
    : matches
  if (sessionHostId && matches.length > 0 && hostMatches.length === 0) {
    // Identical paths can belong to different hosts; never attribute a tagged transcript to another machine.
    return folderProject(cwd)
  }

  const hostBuckets = new Set(hostMatches.map((candidate) => candidate.hostKey))
  if (!sessionHostId && hostBuckets.size > 1) {
    return folderProject(cwd)
  }

  const bestCandidate = hostMatches[0]
  if (!bestCandidate) {
    return folderProject(cwd)
  }
  return projectForCandidate(bestCandidate, projectLabelByKey) ?? folderProject(cwd)
}

function projectForCandidate(
  candidate: SessionProjectCandidate,
  projectLabelByKey: ReadonlyMap<string, string>
): AiVaultSessionProject | null {
  const key = toAiVaultProjectKey(candidate.projectId, candidate.repoId)
  if (!key) {
    return null
  }
  return {
    kind: 'repo',
    key,
    label: projectLabelByKey.get(key) ?? key,
    ...(candidate.projectId ? { projectId: candidate.projectId } : {}),
    ...(candidate.repoId ? { repoId: candidate.repoId } : {}),
    hostKey: candidate.hostKey
  }
}

function compareCandidates(left: SessionProjectCandidate, right: SessionProjectCandidate): number {
  const lengthDifference = right.normalizedPath.length - left.normalizedPath.length
  if (lengthDifference !== 0) {
    return lengthDifference
  }
  if (left.source === right.source) {
    return 0
  }
  return left.source === 'worktree' ? -1 : 1
}

function folderProject(cwd: string | null): AiVaultSessionProject {
  return {
    kind: 'folder',
    key: folderGroupKey(cwd),
    label: folderLabel(cwd)
  }
}
