import { aiVaultWorkspaceScopeRoot } from '../../../../../../shared/ai-vault/scanning/ai-vault-workspace-scope-root'
import type { AiVaultProjectContext, ProjectResolverArgs } from './ai-vault-project-context'
export type { AiVaultProjectContext } from './ai-vault-project-context'
import {
  getRepoHostIdentity,
  getRepoHostIdentityForParts
} from '../../../../../../shared/repository/repo-host-identity'

import { managedWorktreeDirectories } from '../../../../../../shared/worktree/visibility/ownership'
import { aiVaultPriorWorktreePaths } from '../../../../../../shared/ai-vault/scanning/ai-vault-prior-worktree-paths'
import {
  compareProjectCandidates,
  compareAliasedProjectCandidates
} from './ai-vault-project-candidate-order'
import { resolveActiveProjectKey } from './ai-vault-project-key'
import { toAiVaultProjectKey } from '../../../../../../shared/ai-vault/scanning/ai-vault-project-key'
import {
  getRepoExecutionHostId,
  normalizeExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import type { ProjectHostSetupProjection } from '../../../../../../shared/project/host-setup/project-host-setup-projection'
import type { AiVaultSession } from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import { getProjectHostSetupLookup } from '../../../../../../shared/project/host-setup/project-host-setup-lookup'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../../../shared/worktree/types'

import { normalizeRuntimePathForComparison } from '../../../../../../shared/file-access/cross-platform-path'
import {
  folderProject,
  canonicalAiVaultSessionProject,
  aiVaultSessionProjectCwdKey,
  matchAiVaultProjectCandidates,
  makeProjectCandidate,
  resolveCandidateHostId,
  hasCandidatePath,
  type SessionProjectCandidate
} from './ai-vault-session-project-candidates'
import type { AiVaultSessionProject } from '../../../../../../shared/ai-vault/session-display/ai-vault-session-filters'
import {
  aiVaultCandidateProject,
  aiVaultFolderProject,
  resolveStructuredAiVaultSessionProject
} from './ai-vault-structured-session-project'

export type { AiVaultSessionProject } from '../../../../../../shared/ai-vault/session-display/ai-vault-session-filters'

export function buildAiVaultProjectContext({
  folderWorkspaces,
  repos,
  worktrees,
  projectHostSetupProjection,
  activeRepo,
  activeWorktree,
  sessions,
  settings
}: ProjectResolverArgs): AiVaultProjectContext {
  const owners = getProjectHostSetupLookup(projectHostSetupProjection.setups)

  return {
    activeProjectKey: resolveActiveProjectKey(activeRepo, activeWorktree, owners),
    activeRepoId: activeRepo?.id ?? activeWorktree?.repoId ?? null,
    projectLabelByKey: buildProjectLabelByKey(repos, projectHostSetupProjection),
    sessionProjectById: buildAiVaultSessionProjectById({
      folderWorkspaces,
      repos,
      worktrees,
      projectHostSetupProjection,
      sessions,
      settings
    })
  }
}

/** Build a session-independent project resolver that caches attributions across streaming batches. */
export function createAiVaultSessionProjectResolver({
  folderWorkspaces = [],
  repos,
  worktrees,
  projectHostSetupProjection,
  settings
}: Omit<ProjectResolverArgs, 'activeRepo' | 'activeWorktree' | 'sessions'>): {
  buildMap: (sessions: readonly AiVaultSession[]) => Map<string, AiVaultSessionProject>
} {
  const repoById = new Map(repos.map((repo) => [getRepoHostIdentity(repo), repo]))
  const owners = getProjectHostSetupLookup(projectHostSetupProjection.setups)
  const projectLabelByKey = buildProjectLabelByKey(repos, projectHostSetupProjection)
  const candidates = buildProjectCandidates(
    worktrees,
    projectHostSetupProjection,
    repoById,
    owners,
    settings
  )
  const projectsByHostAndCwd = new Map<
    ExecutionHostId | null,
    Map<string | null, AiVaultSessionProject>
  >()
  const bySession = new WeakMap<AiVaultSession, AiVaultSessionProject>()
  const resolve = (session: AiVaultSession): AiVaultSessionProject => {
    const cached = bySession.get(session)
    if (cached) {
      return cached
    }
    const owned =
      canonicalAiVaultSessionProject(session, projectLabelByKey) ??
      resolveStructuredAiVaultSessionProject(
        session,
        candidates,
        folderWorkspaces,
        projectLabelByKey
      )
    if (owned) {
      bySession.set(session, owned)
      return owned
    }
    const host = normalizeExecutionHostId(session.executionHostId)
    const projectsByCwd =
      projectsByHostAndCwd.get(host) ?? new Map<string | null, AiVaultSessionProject>()
    projectsByHostAndCwd.set(host, projectsByCwd)
    const cwdKey = aiVaultSessionProjectCwdKey(session)
    const project =
      projectsByCwd.get(cwdKey) ?? resolveSessionProject(session, candidates, projectLabelByKey)
    projectsByCwd.set(cwdKey, project)
    const resolved = { ...project }
    bySession.set(session, resolved)
    return resolved
  }
  return {
    buildMap: (sessions) => new Map(sessions.map((session) => [session.id, resolve(session)]))
  }
}

export function buildAiVaultSessionProjectById(
  args: Omit<ProjectResolverArgs, 'activeRepo' | 'activeWorktree'>
): Map<string, AiVaultSessionProject> {
  return createAiVaultSessionProjectResolver(args).buildMap(args.sessions)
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

function buildProjectCandidates(
  worktrees: readonly Worktree[],
  projection: ProjectHostSetupProjection,
  repoById: ReadonlyMap<string, Repo>,
  owners: ReturnType<typeof getProjectHostSetupLookup>,
  settings?: ProjectResolverArgs['settings']
): SessionProjectCandidate[] {
  const candidates: SessionProjectCandidate[] = []
  const setupRepoIds = new Set<string>()
  const pathKey = (host: string, path: string) =>
    JSON.stringify([host, normalizeRuntimePathForComparison(path)])
  const occupied = new Set([
    ...worktrees.map((row) => pathKey(row.hostId ?? 'local', row.path)),
    ...projection.setups.map((row) => pathKey(row.executionHostId ?? row.hostId, row.path))
  ])

  for (const worktree of worktrees) {
    const root = aiVaultWorkspaceScopeRoot(worktree)
    if (!hasCandidatePath(root)) {
      continue
    }
    const repo = repoById.get(
      getRepoHostIdentityForParts(worktree.repoId, worktree.hostId ?? 'local')
    )
    const setup = owners.forWorkspace(worktree)
    const candidate = makeProjectCandidate({
      workspaceId: worktree.id,
      source: 'worktree',
      path: root,
      hostKey: resolveCandidateHostId(
        worktree.hostId,
        setup?.hostId,
        repo ? getRepoExecutionHostId(repo) : null
      ),
      projectId: owners.projectId(worktree) ?? null,
      repoId: worktree.repoId
    })
    candidates.push(candidate)
    for (const path of aiVaultPriorWorktreePaths(worktree)) {
      if (!occupied.has(pathKey(candidate.hostKey, path))) {
        candidates.push(makeProjectCandidate({ ...candidate, source: 'prior', path }))
      }
    }
  }
  for (const setup of projection.setups) {
    if (setup.repoId) {
      if (hasCandidatePath(setup.path)) {
        setupRepoIds.add(getRepoHostIdentityForParts(setup.repoId, getRepoExecutionHostId(setup)))
      }
    }
    if (!hasCandidatePath(setup.path)) {
      continue
    }
    candidates.push(
      makeProjectCandidate({
        source: 'setup',
        path: setup.path,
        hostKey: resolveCandidateHostId(setup.hostId, getRepoExecutionHostId(setup)),
        projectId: setup.projectId,
        repoId: setup.repoId || null
      })
    )
  }

  for (const repo of repoById.values()) {
    if (settings) {
      const hostKey = getRepoExecutionHostId(repo)
      for (const path of managedWorktreeDirectories(repo, settings)) {
        candidates.push(
          makeProjectCandidate({
            source: 'setup',
            path,
            hostKey,
            repoId: repo.id,
            projectId: owners.projectId({ repoId: repo.id, hostId: hostKey }) ?? null
          })
        )
      }
    }
    if (setupRepoIds.has(getRepoHostIdentity(repo))) {
      continue
    }
    if (!hasCandidatePath(repo.path)) {
      continue
    }
    candidates.push(
      makeProjectCandidate({
        source: 'setup',
        path: repo.path,
        hostKey: getRepoExecutionHostId(repo),
        projectId: null,
        repoId: repo.id
      })
    )
  }

  return candidates
}

function resolveSessionProject(
  session: AiVaultSession,
  candidates: readonly SessionProjectCandidate[],
  projectLabelByKey: ReadonlyMap<string, string>
): AiVaultSessionProject {
  const cwd = session.cwd
  if (!cwd) {
    return { kind: 'unknown', key: 'unknown', label: '' }
  }

  const compare = session.cwdAliases?.length
    ? compareAliasedProjectCandidates
    : compareProjectCandidates
  const matches = matchAiVaultProjectCandidates(session, cwd, candidates, compare)
  const sessionHostId = normalizeExecutionHostId(session.executionHostId)
  const hostMatches = sessionHostId
    ? matches.filter((candidate) => candidate.hostKey === sessionHostId)
    : matches
  if (sessionHostId && matches.length > 0 && hostMatches.length === 0) {
    // Why: same-path projects can exist on several hosts; a tagged transcript
    // should never be attributed to a project on a different machine.
    return aiVaultFolderProject(cwd)
  }

  const hostBuckets = new Set(hostMatches.map((candidate) => candidate.hostKey))
  if (!sessionHostId && hostBuckets.size > 1) {
    return aiVaultFolderProject(cwd)
  }

  const bestCandidate = hostMatches[0]
  if (
    !bestCandidate ||
    hostMatches.some(
      (candidate) =>
        compare(candidate, bestCandidate) === 0 &&
        toAiVaultProjectKey(candidate.projectId, candidate.repoId) !==
          toAiVaultProjectKey(bestCandidate.projectId, bestCandidate.repoId)
    )
  ) {
    return folderProject(cwd)
  }

  return aiVaultCandidateProject(bestCandidate, projectLabelByKey)
}
