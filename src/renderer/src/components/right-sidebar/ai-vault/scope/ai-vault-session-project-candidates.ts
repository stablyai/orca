import { createNormalizedAiVaultScopeCwdMatcher } from '../../../../../../shared/ai-vault/scanning/ai-vault-scope-cwd-match'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import type { ProjectHostSetupProjection } from '../../../../../../shared/project/host-setup/project-host-setup-projection'
import type { ProjectHostSetup } from '../../../../../../shared/project/project-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { normalizeRuntimePathForComparison } from '../../../../../../shared/file-access/cross-platform-path'

export type SessionProjectCandidate = {
  source: 'worktree' | 'setup'
  /** The Orca workspace id a structured session records; null for setup/repo path candidates. */
  worktreeId: string | null
  normalizedPath: string
  hostKey: ExecutionHostId
  projectId: string | null
  repoId: string | null
  // Precomputed so a 500-session pass doesn't re-normalize every root per session.
  ownsNormalizedCwd: ReturnType<typeof createNormalizedAiVaultScopeCwdMatcher>
}

export function buildSetupByRepoId(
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

export function buildProjectCandidates(
  worktrees: readonly Worktree[],
  projection: ProjectHostSetupProjection,
  repoById: ReadonlyMap<string, Repo>,
  setupByRepoId: ReadonlyMap<string, ProjectHostSetup>
): SessionProjectCandidate[] {
  const candidates: SessionProjectCandidate[] = []
  const setupRepoIds = new Set<string>()

  for (const worktree of worktrees) {
    if (!hasCandidatePath(worktree.path)) {
      continue
    }
    const repo = repoById.get(worktree.repoId)
    const setup = setupByRepoId.get(worktree.repoId)
    candidates.push(
      makeProjectCandidate({
        source: 'worktree',
        worktreeId: worktree.id,
        path: worktree.path,
        hostKey: resolveCandidateHostId(
          worktree.hostId,
          setup?.hostId,
          repo ? getRepoExecutionHostId(repo) : null
        ),
        projectId: worktree.projectId ?? setup?.projectId ?? null,
        repoId: worktree.repoId
      })
    )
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
        worktreeId: null,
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
        worktreeId: null,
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
