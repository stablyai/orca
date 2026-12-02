import type { AgentSenderRevision } from '../../../../../../src/shared/orchestration/mailbox/agent-sender-associations'

export const MAX_SENDER_SYNC_FAILURES = 3

export function isSameEpochOlder(
  candidate: AgentSenderRevision,
  baseline: AgentSenderRevision
): boolean {
  return candidate.epoch === baseline.epoch && candidate.revision < baseline.revision
}

export function isSameEpochAtMost(
  candidate: AgentSenderRevision,
  baseline: AgentSenderRevision
): boolean {
  return candidate.epoch === baseline.epoch && candidate.revision <= baseline.revision
}

function advanceRevisionMap(
  map: Map<string, AgentSenderRevision>,
  scopeKey: string,
  revision: AgentSenderRevision
): boolean {
  const previous = map.get(scopeKey)
  if (!previous || !isSameEpochAtMost(revision, previous)) {
    map.set(scopeKey, revision)
    return true
  }
  return false
}

/** Tracks omitted sender revisions per (host, worktree) scope so stale sender metadata is cleared
 *  when list replies cannot deliver it, without blanking senders during normal staged fetches or
 *  retrying failed list replies indefinitely. */
export function createMobileAgentSenderOmissionTracker() {
  const omittedRevisions = new Map<string, AgentSenderRevision>()
  const pendingSenderSyncs = new Map<string, AgentSenderRevision>()
  const unsatisfiableRevisions = new Map<string, AgentSenderRevision>()
  const syncFailures = new Map<string, number>()

  return {
    clearScope(scopeKey: string): void {
      omittedRevisions.delete(scopeKey)
      pendingSenderSyncs.delete(scopeKey)
      unsatisfiableRevisions.delete(scopeKey)
      syncFailures.delete(scopeKey)
    },
    isOlderThanOmitted(scopeKey: string, revision: AgentSenderRevision): boolean {
      const omitted = omittedRevisions.get(scopeKey)
      return Boolean(omitted && isSameEpochOlder(revision, omitted))
    },
    acceptPublication(scopeKey: string, revision: AgentSenderRevision): void {
      const omitted = omittedRevisions.get(scopeKey)
      if (omitted && !isSameEpochOlder(revision, omitted)) {
        omittedRevisions.delete(scopeKey)
      }
      const pending = pendingSenderSyncs.get(scopeKey)
      if (pending && !isSameEpochOlder(revision, pending)) {
        pendingSenderSyncs.delete(scopeKey)
        syncFailures.delete(scopeKey)
      }
      const unsatisfiable = unsatisfiableRevisions.get(scopeKey)
      if (unsatisfiable && !isSameEpochOlder(revision, unsatisfiable)) {
        unsatisfiableRevisions.delete(scopeKey)
      }
    },
    recordOmission(
      scopeKey: string,
      omitted: AgentSenderRevision,
      source: 'list' | 'stream'
    ): 'ignored' | 'pending-sync' | 'unsatisfiable' {
      const previousOmitted = omittedRevisions.get(scopeKey)
      if (previousOmitted && isSameEpochOlder(omitted, previousOmitted)) {
        return 'ignored'
      }
      advanceRevisionMap(omittedRevisions, scopeKey, omitted)
      if (source === 'stream') {
        const unsatisfiable = unsatisfiableRevisions.get(scopeKey)
        if (unsatisfiable && isSameEpochAtMost(omitted, unsatisfiable)) {
          return 'unsatisfiable'
        }
        if (advanceRevisionMap(pendingSenderSyncs, scopeKey, omitted)) {
          syncFailures.delete(scopeKey)
        }
        return 'pending-sync'
      }
      advanceRevisionMap(unsatisfiableRevisions, scopeKey, omitted)
      const pending = pendingSenderSyncs.get(scopeKey)
      if (pending && !isSameEpochOlder(omitted, pending)) {
        pendingSenderSyncs.delete(scopeKey)
        syncFailures.delete(scopeKey)
      }
      return 'unsatisfiable'
    },
    recordSyncFailure(scopeKey: string): boolean {
      const pending = pendingSenderSyncs.get(scopeKey)
      if (!pending) {
        return false
      }
      const attempts = (syncFailures.get(scopeKey) ?? 0) + 1
      if (attempts < MAX_SENDER_SYNC_FAILURES) {
        syncFailures.set(scopeKey, attempts)
        return false
      }
      advanceRevisionMap(unsatisfiableRevisions, scopeKey, pending)
      pendingSenderSyncs.delete(scopeKey)
      syncFailures.delete(scopeKey)
      return true
    },
    markPendingUnsatisfiable(scopeKey: string): boolean {
      const pending = pendingSenderSyncs.get(scopeKey)
      if (!pending) {
        return false
      }
      advanceRevisionMap(unsatisfiableRevisions, scopeKey, pending)
      pendingSenderSyncs.delete(scopeKey)
      syncFailures.delete(scopeKey)
      return true
    },
    needsSync(scopeKey: string): boolean {
      return pendingSenderSyncs.has(scopeKey)
    }
  }
}
