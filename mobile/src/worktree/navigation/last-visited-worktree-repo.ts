import { getRepoIdFromWorktreeId } from '../../../../src/shared/worktree/id'
export const LAST_VISITED_WORKTREE_STORAGE_KEY = 'orca:last-visited-worktree'

export type LastVisitedWorktreeRecord = {
  hostId: string
  worktreeId: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

// Resume turns this record into navigation; reject incomplete history before it can form an invalid route.
export function readLastVisitedWorktreeRecord(
  raw: string | null
): LastVisitedWorktreeRecord | null {
  if (!raw) {
    return null
  }
  try {
    const parsed: unknown = JSON.parse(raw)
    if (
      !isRecord(parsed) ||
      typeof parsed.hostId !== 'string' ||
      typeof parsed.worktreeId !== 'string' ||
      // Empty ids cannot form an actionable route.
      parsed.hostId === '' ||
      parsed.worktreeId === ''
    ) {
      return null
    }
    return { hostId: parsed.hostId, worktreeId: parsed.worktreeId }
  } catch {
    return null
  }
}

export function readLastVisitedWorktreeRepoId(
  visited: Pick<LastVisitedWorktreeRecord, 'worktreeId'> | null
): string | null {
  const repoId = visited ? getRepoIdFromWorktreeId(visited.worktreeId).trim() : ''
  return repoId || null
}
