import type {
  WorkspaceCleanupFailure,
  WorkspaceCleanupRemoveResult
} from '@/store/slices/workspace-cleanup/workspace-cleanup-removal'
import { getWorkspaceCleanupFailureIdentity } from './run/workspace-cleanup-run-reporter'

export type WorkspaceCleanupRowFailures = Record<string, WorkspaceCleanupFailure>
export type WorkspaceCleanupRowAttempts = Map<string, { token: symbol; removed?: true }>
type BrowseSettlement = Pick<
  WorkspaceCleanupRemoveResult,
  'removedIdentities' | 'removalGuards' | 'failures' | 'keptReplacementFolders'
> & { replacedIdentities?: string[] }

export function startWorkspaceCleanupRowAttempt(
  activeAttempts: WorkspaceCleanupRowAttempts,
  identities: readonly string[]
): {
  owns: (identity: string) => boolean
  canReportFailure: (identity: string) => boolean
  settle: (result: BrowseSettlement) => BrowseSettlement
} {
  const token = Symbol()
  for (const identity of identities) {
    activeAttempts.set(identity, { token })
  }
  const owns = (identity: string): boolean => activeAttempts.get(identity)?.token === token
  const canReportFailure = (identity: string): boolean => {
    const current = activeAttempts.get(identity)
    return current?.token === token && !current.removed
  }
  return {
    owns,
    canReportFailure,
    settle: ({ removedIdentities: deleted, removalGuards, failures, keptReplacementFolders }) => {
      const ownedFailures = failures.filter((failure) =>
        canReportFailure(getWorkspaceCleanupFailureIdentity(failure))
      )
      const ownedKept = keptReplacementFolders?.filter((kept) =>
        owns(getWorkspaceCleanupFailureIdentity(kept))
      )
      const removedIdentities: string[] = []
      const replacedIdentities: string[] = []
      for (const identity of deleted) {
        const current = activeAttempts.get(identity)
        if (current?.token === token) {
          activeAttempts.delete(identity)
        }
        // The run records the original deletion. Browse may already show a replacement pairing.
        if (removalGuards?.get(identity)?.() === false) {
          if (current?.token === token) {
            replacedIdentities.push(identity)
          }
          continue
        }
        removedIdentities.push(identity)
        if (current && current.token !== token) {
          // An authoritative deletion suppresses errors, but the retry still owns its phase.
          current.removed = true
        }
      }
      return {
        removedIdentities,
        ...(replacedIdentities.length ? { replacedIdentities } : {}),
        failures: ownedFailures,
        ...(ownedKept && ownedKept.length > 0 ? { keptReplacementFolders: ownedKept } : {})
      }
    }
  }
}

/**
 * Applies a settlement to Browse's per-row failures with the same rule as the run summary: a
 * provisional report (timeout, pending skip) never replaces a definitive failure, so a late or
 * repeated timeout cannot hide the real error or drop its Delete anyway. A new attempt clears
 * the row's entry first, so its own provisional reports still land.
 */
export function mergeWorkspaceCleanupRowFailures(
  current: WorkspaceCleanupRowFailures,
  result: BrowseSettlement
): WorkspaceCleanupRowFailures {
  const kept = result.keptReplacementFolders ?? []
  const expired = result.replacedIdentities ?? []
  if (
    !result.removedIdentities.length &&
    !result.failures.length &&
    !kept.length &&
    !expired.some((identity) => current[identity]?.provisional)
  ) {
    return current
  }
  const next = { ...current }
  for (const identity of expired) {
    if (next[identity]?.provisional) {
      delete next[identity]
    }
  }
  for (const identity of result.removedIdentities) {
    delete next[identity]
  }
  for (const folder of kept) {
    delete next[getWorkspaceCleanupFailureIdentity(folder)]
  }
  for (const failure of result.failures) {
    const identity = getWorkspaceCleanupFailureIdentity(failure)
    const existing = next[identity]
    if (failure.provisional && existing && !existing.provisional) {
      continue
    }
    next[identity] = failure
  }
  return next
}
