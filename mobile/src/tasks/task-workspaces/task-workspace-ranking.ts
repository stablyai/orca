import type { TaskWorkspace } from './task-workspaces'

export type RankedWorkspace = {
  workspace: TaskWorkspace
  rank: number
  index: number
  numberOnly?: boolean
}

export type WorkspaceMatch = RankedWorkspace | undefined

export type RepoTaskBucket = {
  byUrlScope?: Map<string, RankedWorkspace>
  byRepoWithoutUrl?: Map<string, RankedWorkspace>
  byRepoAny: Map<string, RankedWorkspace>
  mounted?: Map<string, { scope: string; best?: RankedWorkspace } | null>
}

export function isBetter(candidate: RankedWorkspace, current: WorkspaceMatch): boolean {
  return (
    !current ||
    candidate.rank > current.rank ||
    (candidate.rank === current.rank && candidate.index < current.index)
  )
}

export function pickBetter(left: WorkspaceMatch, right: WorkspaceMatch) {
  return right && isBetter(right, left) ? right : left
}

export function putBest(
  map: Map<string, RankedWorkspace>,
  key: string,
  candidate: RankedWorkspace
): void {
  if (isBetter(candidate, map.get(key))) {
    map.set(key, candidate)
  }
}
