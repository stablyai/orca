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
  let fenceToken = 0
  const omittedRevisions = new Map<string, AgentSenderRevision>()
  const pendingSenderSyncs = new Map<string, AgentSenderRevision>()
  const pendingSyncTokens = new Map<string, number>()
  const publicationTokens = new Map<string, number>()
  const unsatisfiableRevisions = new Map<string, AgentSenderRevision>()
  const syncFailures = new Map<string, number>()

  function markPendingUnsatisfiable(scopeKey: string, maxFenceToken?: number): boolean {
    const pending = pendingSenderSyncs.get(scopeKey)
    if (!pending) {
      return false
    }
    if (maxFenceToken !== undefined && (pendingSyncTokens.get(scopeKey) ?? 0) > maxFenceToken) {
      return false
    }
    advanceRevisionMap(unsatisfiableRevisions, scopeKey, pending)
    pendingSenderSyncs.delete(scopeKey)
    pendingSyncTokens.delete(scopeKey)
    syncFailures.delete(scopeKey)
    return true
  }

  return {
    captureListFence(): number {
      return fenceToken
    },
    clearScope(scopeKey: string): void {
      omittedRevisions.delete(scopeKey)
      pendingSenderSyncs.delete(scopeKey)
      pendingSyncTokens.delete(scopeKey)
      publicationTokens.delete(scopeKey)
      unsatisfiableRevisions.delete(scopeKey)
      syncFailures.delete(scopeKey)
    },
    clearHost(matches: (host: string) => boolean): boolean {
      let cleared = false
      for (const map of [
        omittedRevisions,
        pendingSenderSyncs,
        pendingSyncTokens,
        publicationTokens,
        unsatisfiableRevisions,
        syncFailures
      ]) {
        for (const key of map.keys()) {
          const [entryHost]: [string, string] = JSON.parse(key)
          if (matches(entryHost)) {
            map.delete(key)
            cleared = true
          }
        }
      }
      return cleared
    },
    clearPublicationToken(host: string, scope: string, scopeKey: string): void {
      if (scope !== '*') {
        publicationTokens.delete(scopeKey)
        return
      }
      for (const key of publicationTokens.keys()) {
        const [tokenHost]: [string, string] = JSON.parse(key)
        if (tokenHost === host) {
          publicationTokens.delete(key)
        }
      }
    },
    notePublication(scopeKey: string): void {
      publicationTokens.set(scopeKey, ++fenceToken)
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
        pendingSyncTokens.delete(scopeKey)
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
          pendingSyncTokens.set(scopeKey, ++fenceToken)
          syncFailures.delete(scopeKey)
        }
        return 'pending-sync'
      }
      advanceRevisionMap(unsatisfiableRevisions, scopeKey, omitted)
      const pending = pendingSenderSyncs.get(scopeKey)
      if (pending && !isSameEpochOlder(omitted, pending)) {
        pendingSenderSyncs.delete(scopeKey)
        pendingSyncTokens.delete(scopeKey)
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
      pendingSyncTokens.delete(scopeKey)
      syncFailures.delete(scopeKey)
      return true
    },
    markPendingUnsatisfiable,
    shouldClearMarkerlessList(
      scopeKey: string,
      source: 'list' | 'superseded-list',
      listFence?: number
    ): boolean {
      const retiredPending = markPendingUnsatisfiable(scopeKey, listFence)
      // Never wipe senders while a newer pending omission awaits its own fetch or after a newer publication landed.
      if (
        pendingSenderSyncs.has(scopeKey) ||
        (listFence !== undefined && (publicationTokens.get(scopeKey) ?? 0) > listFence)
      ) {
        return false
      }
      return source === 'list' || retiredPending
    },
    needsSync(scopeKey: string): boolean {
      return pendingSenderSyncs.has(scopeKey)
    }
  }
}
