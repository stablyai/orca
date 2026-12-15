import { createNormalizedAiVaultScopeCwdMatcher } from '../../../../../../shared/ai-vault/scanning/ai-vault-scope-cwd-match'
import {
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { normalizeRuntimePathForComparison } from '../../../../../../shared/file-access/cross-platform-path'
import { splitWorktreeIdForFilesystem } from '../../../../../../shared/worktree/id'
import type { Worktree } from '../../../../../../shared/worktree/types'

export type SessionProjectCandidate = {
  source: 'worktree' | 'prior' | 'setup'
  normalizedPath: string
  hostKey: ExecutionHostId
  projectId: string | null
  repoId: string | null
  // Precomputed so a 500-session pass doesn't re-normalize every root per session.
  ownsNormalizedCwd: ReturnType<typeof createNormalizedAiVaultScopeCwdMatcher>
}

export function makeProjectCandidate(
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

export function resolveCandidateHostId(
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

export function hasCandidatePath(pathValue: string): boolean {
  return pathValue.trim().length > 0
}

/** Paths a worktree held before a folder move or rename, excluding its current path and other repos. */
export function priorWorktreePaths(worktree: Worktree, currentPath: string): string[] {
  const current = currentPath.trim()
  const seen = new Set<string>()
  const paths: string[] = []
  for (const priorWorktreeId of worktree.priorWorktreeIds ?? []) {
    const parsed = splitWorktreeIdForFilesystem(priorWorktreeId)
    const path = parsed?.worktreePath.trim() ?? ''
    if (
      !parsed ||
      parsed.repoId !== worktree.repoId ||
      !path ||
      path === current ||
      seen.has(path)
    ) {
      continue
    }
    seen.add(path)
    paths.push(path)
  }
  return paths
}

const CANDIDATE_SOURCE_RANK: Record<SessionProjectCandidate['source'], number> = {
  worktree: 0,
  setup: 1,
  prior: 2
}

export function compareCandidates(
  left: SessionProjectCandidate,
  right: SessionProjectCandidate
): number {
  const lengthDifference = right.normalizedPath.length - left.normalizedPath.length
  if (lengthDifference !== 0) {
    return lengthDifference
  }
  return CANDIDATE_SOURCE_RANK[left.source] - CANDIDATE_SOURCE_RANK[right.source]
}
