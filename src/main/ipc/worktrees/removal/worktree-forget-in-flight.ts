import type { RemoveWorktreeResult } from '#shared/worktree/create-types'

export type WorktreeForgetInFlightEntry = {
  optionsKey: string
  promise: Promise<RemoveWorktreeResult>
}

export function worktreeForgetOptionsKey(requirePhysicalStop: boolean): string {
  return requirePhysicalStop ? 'forget-local:strict' : 'forget-local:best-effort'
}

export function joinCompatibleWorktreeForget(
  inFlight: WorktreeForgetInFlightEntry | undefined,
  optionsKey: string,
  worktreeId: string
): Promise<RemoveWorktreeResult> | null {
  if (!inFlight) {
    return null
  }
  if (inFlight.optionsKey === optionsKey) {
    return inFlight.promise
  }
  throw new Error(`Worktree deletion already in progress: ${worktreeId}`)
}
