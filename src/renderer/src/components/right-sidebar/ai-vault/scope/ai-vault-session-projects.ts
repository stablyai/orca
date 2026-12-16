import { createNormalizedAiVaultScopeCwdMatcher } from '../../../../../../shared/ai-vault/scanning/ai-vault-scope-cwd-match'
import { resolveActiveProjectKey } from './ai-vault-project-key'
import { aiVaultPriorWorktreePaths } from '../../../../../../shared/ai-vault/scanning/ai-vault-prior-worktree-paths'
import {
  compareAliasedProjectCandidates,
  compareProjectCandidates,
  type AiVaultProjectCandidateSource
} from './ai-vault-project-candidate-order'
import { toAiVaultProjectKey } from '../../../../../../shared/ai-vault/scanning/ai-vault-project-key'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import type { ProjectHostSetupProjection } from '../../../../../../shared/project/host-setup/project-host-setup-projection'
import type { AiVaultSession } from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import type { ProjectHostSetup } from '../../../../../../shared/project/project-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { normalizeRuntimePathForComparison } from '../../../../../../shared/file-access/cross-platform-path'
import { aiVaultWorkspaceScopeRoot } from '../../../../../../shared/ai-vault/scanning/ai-vault-workspace-scope-root'
import {
  aiVaultSessionProjectCwdKey,
  matchAiVaultSessionCwdCandidates
} from '../../../../../../shared/ai-vault/scanning/ai-vault-session-cwd-candidates'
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

type SessionProjectCandidate = {
  source: AiVaultProjectCandidateSource
  normalizedPath: string
  hostKey: ExecutionHostId
  projectId: string | null
  repoId: string | null
  // Precomputed so a 500-session pass doesn't re-normalize every root per session.
  ownsNormalizedCwd: ReturnType<typeof createNormalizedAiVaultScopeCwdMatcher>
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

/** Build a session-independent project resolver that caches attributions across streaming batches. */
export function createAiVaultSessionProjectResolver({
  repos,
  worktrees,
  projectHostSetupProjection
}: Omit<ProjectResolverArgs, 'activeRepo' | 'activeWorktree' | 'sessions'>): {
  buildMap: (sessions: readonly AiVaultSession[]) => Map<string, AiVaultSessionProject>
} {
  const repoById = new Map(repos.map((repo) => [repo.id, repo]))
  const setupByRepoId = buildSetupByRepoId(projectHostSetupProjection.setups)
  const projectLabelByKey = buildProjectLabelByKey(repos, projectHostSetupProjection)
  const candidates = buildProjectCandidates(
    worktrees,
    projectHostSetupProjection,
    repoById,
    setupByRepoId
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

/** Separate attribution from active workspace state so memoized maps survive workspace switches. */
export function buildAiVaultSessionProjectById(
  args: Omit<ProjectResolverArgs, 'activeRepo' | 'activeWorktree'>
): Map<string, AiVaultSessionProject> {
  return createAiVaultSessionProjectResolver(args).buildMap(args.sessions)
}

function buildSetupByRepoId(
  setups: readonly ProjectHostSetup[]
): ReadonlyMap<string, ProjectHostSetup> {
  const setupByRepoId = new Map<string, ProjectHostSetup>()
  for (const setup of setups) {
    if (setup.repoId && !setupByRepoId.has(setup.repoId)) {
      setupByRepoId.set(setup.repoId, setup)
    }
  }
  return setupByRepoId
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
  setupByRepoId: ReadonlyMap<string, ProjectHostSetup>
): SessionProjectCandidate[] {
  const candidates: SessionProjectCandidate[] = []
  const setupRepoIds = new Set<string>()

  for (const worktree of worktrees) {
    const root = aiVaultWorkspaceScopeRoot(worktree)
    if (!hasCandidatePath(root)) {
      continue
    }
    const repo = repoById.get(worktree.repoId)
    const setup = setupByRepoId.get(worktree.repoId)
    const owner = {
      hostKey: resolveCandidateHostId(
        worktree.hostId,
        setup?.hostId,
        repo ? getRepoExecutionHostId(repo) : null
      ),
      projectId: worktree.projectId ?? setup?.projectId ?? null,
      repoId: worktree.repoId
    }
    candidates.push(makeProjectCandidate({ ...owner, source: 'worktree', path: root }))
    // Sessions recorded before a folder move still belong to the project.
    for (const path of aiVaultPriorWorktreePaths(worktree)) {
      candidates.push(makeProjectCandidate({ ...owner, source: 'prior', path }))
    }
  }

  for (const setup of projection.setups) {
    if (setup.repoId) {
      if (hasCandidatePath(setup.path)) {
        setupRepoIds.add(setup.repoId)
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
    if (setupRepoIds.has(repo.id)) {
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

function makeProjectCandidate(
  fields: Omit<SessionProjectCandidate, 'normalizedPath' | 'ownsNormalizedCwd'> & { path: string }
): SessionProjectCandidate {
  const { path, ...rest } = fields
  const normalizedPath = normalizeRuntimePathForComparison(path)
  return {
    ...rest,
    normalizedPath,
    ownsNormalizedCwd: createNormalizedAiVaultScopeCwdMatcher([path])
  }
}

function resolveCandidateHostId(
  ...values: readonly (string | null | undefined)[]
): ExecutionHostId {
  for (const value of values) {
    const hostId = normalizeExecutionHostId(value)
    if (hostId) {
      return hostId
    }
  }
  return LOCAL_EXECUTION_HOST_ID
}

function hasCandidatePath(pathValue: string): boolean {
  return pathValue.trim().length > 0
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
  const matches = matchAiVaultSessionCwdCandidates(session, cwd, candidates, compare)
  const sessionHostId = normalizeExecutionHostId(session.executionHostId)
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

  const key = toAiVaultProjectKey(bestCandidate.projectId, bestCandidate.repoId)
  if (!key) {
    return folderProject(cwd)
  }

  return {
    kind: 'repo',
    key,
    label: projectLabelByKey.get(key) ?? key,
    ...(bestCandidate.projectId ? { projectId: bestCandidate.projectId } : {}),
    ...(bestCandidate.repoId ? { repoId: bestCandidate.repoId } : {}),
    hostKey: bestCandidate.hostKey
  }
}

function folderProject(cwd: string): AiVaultSessionProject {
  return {
    kind: 'folder',
    key: folderGroupKey(cwd),
    label: folderLabel(cwd)
  }
}
