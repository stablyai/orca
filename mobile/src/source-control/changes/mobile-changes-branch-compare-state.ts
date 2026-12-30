import type { BranchCompareOutcome } from '../branches/mobile-branch-compare-outcome'
import type { MobileBranchCompareState } from './mobile-source-control-screen-state'

export type ChangesCompareSnapshot = { key: string; outcome: BranchCompareOutcome }

export function resolveChangesBranchCompareState({
  key,
  current,
  previous,
  loading,
  folderProject
}: {
  key: string | null
  current: BranchCompareOutcome | undefined
  previous: ChangesCompareSnapshot | undefined
  loading: boolean
  folderProject: boolean
}): MobileBranchCompareState {
  if (folderProject) {
    return { kind: 'idle' }
  }
  // A settled failure replaces the prior result, even when the base did not change.
  const outcome = current ?? (previous?.key === key ? previous.outcome : undefined)
  switch (outcome?.kind) {
    case 'ready':
      return { kind: 'ready', result: outcome.result }
    case 'failed':
      return { kind: 'error', message: outcome.message }
    case 'unavailable':
      return { kind: 'idle' }
    case undefined:
      return { kind: loading ? 'loading' : 'idle' }
  }
}
