import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'

import { aiVaultScanErrorText } from './ai-vault-scan-issue-copy'
import type { ExecutionHostScope } from '../../../../../../shared/execution-host/execution-host'
import { aiVaultLocalScanKey } from '../../../../../../shared/ai-vault/scanning/ai-vault-local-scan-key'
import {
  useAiVaultPartialSessions,
  type InFlightScan,
  type PartialSessionsState
} from './use-ai-vault-partial-sessions'
import type { AiVaultSessionLimit } from '@/lib/agent-session/history/ai-vault-session-limit'
import { AiVaultSessionPublicationGate } from './ai-vault-session-publication-gate'
import { EMPTY_AI_VAULT_SESSIONS } from '../session-list/ai-vault-session-identity'
import { createAiVaultAppliedScanBuilder, useAppliedAiVaultScan } from './ai-vault-applied-scan'
import { useAiVaultSessionHostRefreshEvents } from '../scope/ai-vault-host-refresh-events'
import { isAiVaultScopeListAskedByPerson } from '../scope/ai-vault-host-scope-choice'
import { AiVaultPendingRefresh, type AiVaultRefreshArgs } from './ai-vault-pending-refresh'
import {
  aiVaultSessionResultCacheKey,
  subscribeAiVaultSessionDeletions
} from '@/lib/agent-session/history/ai-vault-session-result-cache'
import { recentTitleDeletions } from '@/lib/agent-session/history/ai-vault-session-title-replay'
import {
  refreshAiVaultSessionList,
  type AiVaultConditionalSnapshot,
  cacheAiVaultSessionList,
  readCachedAiVaultSessionList,
  readLastAiVaultSessionList
} from '@/lib/agent-session/history/ai-vault-session-list-request'
import { useAiVaultNewSessionRescan } from './ai-vault-new-session-rescan'
import { saveAiVaultSessionList } from '@/lib/agent-session/history/ai-vault-saved-session-lists'
import { useAiVaultAssociationObservation } from './ai-vault-association-observation'
import { createNonSecureContextUuid as createBrowserUuid } from '../../../../../../shared/identifiers/non-secure-context-uuid'
import { claimAiVaultForcedRescan } from './ai-vault-forced-rescan-budget'
import {
  type AiVaultListResult,
  type AiVaultSession,
  isAiVaultScanCancelledError as isAiVaultScanCancellation
} from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import { errorMessage } from '../../../../../../shared/errors/error-message'

// Desktop IPC resolves cancellations; web/runtime RPC rejects, so recognize both.

export function useAiVaultSessionRefresh(
  scopePaths: readonly string[],
  executionHostScope: ExecutionHostScope,
  sessionLimit: AiVaultSessionLimit,
  scopeOnly = false
): {
  error: string | null
  loading: boolean
  /** A foreground refresh is queued or running, even when a cached list hides its spinner. */
  refreshing: boolean
  scopePending: boolean
  refresh: (args?: AiVaultRefreshArgs) => Promise<void>
  scanResult: AiVaultListResult | null
  sessions: readonly AiVaultSession[]
  /** The depth the sessions on screen came from, which trails the selected one during a rescan. */
  loadedSessionLimit: AiVaultSessionLimit | null
} {
  const scanScopeKey = `${aiVaultSessionResultCacheKey(executionHostScope, scopePaths, scopeOnly)}\n${sessionLimit}`
  // A return to the panel opens on the list this scope already holds instead of a skeleton.
  const { scan, applyScan, removeDeletedSessions } = useAppliedAiVaultScan(() => {
    const result = readCachedAiVaultSessionList({
      scopePaths,
      scopeOnly,
      executionHostScope,
      sessionLimit
    })
    return result && { result, limit: sessionLimit, scopeKey: scanScopeKey, scopeOnly }
  })
  const associations = useAiVaultAssociationObservation(executionHostScope)
  const associationsRef = useRef(associations)
  const [loading, setLoading] = useState(false)
  // Starts true: mounting always starts a foreground refresh.
  const [refreshing, setRefreshing] = useState(true)
  const [failure, setFailure] = useState<{ scopeKey: string; cause: string } | null>(null)
  const [terminalScopeKey, setTerminalScopeKey] = useState<string | null>(null)
  const requestTokenRef = useRef<string>(undefined!)
  requestTokenRef.current ??= createBrowserUuid()
  const refreshIdRef = useRef(0)
  const refreshInFlightRef = useRef<InFlightScan | null>(null)
  // One queue per mount; created once, never replaced.
  const [pending] = useState(() => new AiVaultPendingRefresh())
  const conditionalSnapshotRef = useRef<(AiVaultConditionalSnapshot & { scopeKey: string }) | null>(
    null
  )
  const mountedRef = useRef(true)
  const publicationGateRef = useRef<AiVaultSessionPublicationGate>(undefined!)
  publicationGateRef.current ??= new AiVaultSessionPublicationGate()
  const partialStateRef = useRef<PartialSessionsState | null>(null)
  // Workspace or Project rows would pass for All's list while it loads or after it fails; the filter narrows the rest.
  const shown = scan?.scopeOnly && !scopeOnly ? null : scan
  const shownRef = useRef(shown)
  // Kept through rescans so a repeat failure doesn't blink; shown only for the scope that failed.
  const error = failure?.scopeKey === scanScopeKey ? aiVaultScanErrorText(failure.cause) : null
  const scopePathsRef = useRef<readonly string[]>(scopePaths)
  scopePathsRef.current = scopePaths
  const scopeOnlyRef = useRef(scopeOnly)
  const executionHostScopeRef = useRef<ExecutionHostScope>(executionHostScope)
  executionHostScopeRef.current = executionHostScope
  const sessionLimitRef = useRef(sessionLimit)
  // Keep render pure for React Doctor; layout effect still lands before refresh effects.
  useLayoutEffect(() => {
    sessionLimitRef.current = sessionLimit
    scopeOnlyRef.current = scopeOnly
    associationsRef.current = associations
    shownRef.current = shown
  }, [associations, scopeOnly, sessionLimit, shown])
  const currentScanScopeKey = useCallback(
    () =>
      `${aiVaultSessionResultCacheKey(
        executionHostScopeRef.current,
        scopePathsRef.current,
        scopeOnlyRef.current
      )}\n${sessionLimitRef.current}`,
    []
  )
  const currentLocalScanKey = useCallback(
    () =>
      aiVaultLocalScanKey({
        scopePaths: scopePathsRef.current,
        scopeOnly: scopeOnlyRef.current,
        includeAntigravityIdeSessions: true,
        limit: sessionLimitRef.current === 'unlimited' ? undefined : sessionLimitRef.current,
        unlimited: sessionLimitRef.current === 'unlimited'
      }),
    []
  )
  const refresh = useCallback(
    async (args: AiVaultRefreshArgs = {}): Promise<void> => {
      if (args.background !== true) {
        setRefreshing(true)
      }
      const observation = associationsRef.current
      const associationRevision = observation.getSnapshot()
      const associationCurrent = () =>
        observation === associationsRef.current && associationRevision === observation.getSnapshot()
      const hostScope = executionHostScopeRef.current
      const selectedLimit = sessionLimitRef.current
      const request = {
        scopePaths: scopePathsRef.current,
        scopeOnly: scopeOnlyRef.current,
        executionHostScope: hostScope,
        sessionLimit: selectedLimit
      }
      const { scopeOnly } = request
      const baseKey = aiVaultSessionResultCacheKey(hostScope, request.scopePaths, scopeOnly)
      const scanKey = `${baseKey}\n${selectedLimit}`
      // Contact regained with a host after this point rescans it once.
      const toAppliedScan = createAiVaultAppliedScanBuilder(scanKey, request)
      const applyListed = (published: AiVaultListResult, scanned = false) =>
        applyScan(toAppliedScan(published, scanned), (applied) => {
          conditionalSnapshotRef.current = published.fingerprint
            ? { scopeKey: scanKey, fingerprint: published.fingerprint, result: applied }
            : null
          // The applied rows keep their identity when a rescan changed nothing, so the save skips.
          if (scanned) {
            void saveAiVaultSessionList(baseKey, selectedLimit, applied)
          }
        })
      const cachedResult =
        args.reuseLoadedDepth === true ? readCachedAiVaultSessionList(request) : null
      if (cachedResult) {
        setFailure(null)
        setTerminalScopeKey(null)
        publicationGateRef.current.publish(cachedResult, (published) => {
          if (mountedRef.current && scanKey === currentScanScopeKey() && associationCurrent()) {
            applyListed(published)
          }
        })
        setLoading(false)
      } else if (args.reuseLoadedDepth === true) {
        publicationGateRef.current.showUntilPublished(
          readLastAiVaultSessionList(request),
          // Chat links only change which rows are linked; the stale list is replaced by the rescan anyway.
          ({ result, limit }) => {
            if (mountedRef.current && scanKey === currentScanScopeKey()) {
              applyScan({ result, limit, scopeKey: scanKey, scopeOnly, stale: true })
            }
          }
        )
      }
      // Queue scope changes during an in-flight scan so the new view still refreshes.
      if (refreshInFlightRef.current) {
        pending.queue(args, cachedResult !== null)
        if (args.force === true && args.background !== true) {
          void window.api.aiVault
            .cancelListSessions({ requestToken: requestTokenRef.current })
            .catch((error: unknown) => console.warn('Could not cancel Session History scan', error))
        }
        return
      }

      // A panel that reopens can join a scan whose first batches are already in transit.
      refreshInFlightRef.current = {
        deleted: hostScope === 'local' ? recentTitleDeletions().map((item) => item.matches) : []
      }
      const refreshId = refreshIdRef.current + 1
      refreshIdRef.current = refreshId
      // Count manual refresh against the throttle to prevent an immediate automatic full scan.
      if (args.force === true) {
        claimAiVaultForcedRescan(true)
      }
      // Background cache hits must not flash a loading spinner on every refocus.
      if (args.background !== true && !cachedResult) {
        setLoading(true)
      }
      setTerminalScopeKey(null)
      const requestCurrent = () =>
        mountedRef.current &&
        refreshIdRef.current === refreshId &&
        scanKey === currentScanScopeKey() &&
        associationCurrent()
      try {
        const previous = conditionalSnapshotRef.current
        const result = await refreshAiVaultSessionList(
          request,
          { force: args.force, poll: args.poll === true, requestToken: requestTokenRef.current },
          previous?.scopeKey === scanKey ? previous : undefined
        )
        // Reject superseded or old-scope replies before they can repaint History.
        if (!requestCurrent()) {
          return
        }
        if (result.cancelled) {
          setTerminalScopeKey(scanKey)
          return
        }
        setFailure(null)
        partialStateRef.current = null
        cacheAiVaultSessionList(request, result, { replaceHostEntries: args.force === true })
        publicationGateRef.current.publish(result, (published) => {
          if (requestCurrent()) {
            applyListed(published, true)
          }
        })
      } catch (err) {
        // Cancellation means another shared scan superseded this one; do not replace its incoming list with an error.
        if (requestCurrent()) {
          setTerminalScopeKey(scanKey)
          if (!isAiVaultScanCancellation(err)) {
            setFailure({
              scopeKey: scanKey,
              cause: errorMessage(err)
            })
          }
        }
      } finally {
        if (refreshIdRef.current === refreshId) {
          refreshInFlightRef.current = null
        }
        if (mountedRef.current && refreshIdRef.current === refreshId) {
          setLoading(false)
          const queued = pending.take()
          setRefreshing(queued?.foreground === true)
          if (queued) {
            void refresh(queued)
          }
        }
      }
      // Read changing scope through refs; recursion requires a stable refresh identity.
    },
    [applyScan, currentScanScopeKey, pending]
  )

  useEffect(() => {
    mountedRef.current = true
    const publicationGate = publicationGateRef.current
    const unsubscribe = subscribeAiVaultSessionDeletions((matches) => {
      publicationGate.removeDeletedSessions(matches)
      removeDeletedSessions(matches)
      // A buffered batch may arrive even before this scan's first partial result.
      refreshInFlightRef.current?.deleted.push(matches)
      const partial = partialStateRef.current
      if (partial) {
        for (const [id, row] of partial.byId) {
          if (matches(row)) {
            partial.byId.delete(id)
            partial.sortMsById.delete(id)
          }
        }
      }
      if (conditionalSnapshotRef.current?.result.sessions.some(matches)) {
        conditionalSnapshotRef.current = null
      }
    })
    return () => {
      unsubscribe()
      mountedRef.current = false
      partialStateRef.current = null
      publicationGate.cancel()
      pending.clear()
      refreshIdRef.current += 1
      refreshInFlightRef.current = null
      // The scan keeps running so the host caches it; the next visit joins it rather than restarting.
    }
  }, [pending, removeDeletedSessions])

  // Panel entry reuses the renderer result, else paints the last list while the host answers.
  useEffect(() => {
    partialStateRef.current = null
    publicationGateRef.current.cancel()
    pending.clear()
    if (refreshInFlightRef.current) {
      void window.api.aiVault.cancelListSessions({
        requestToken: requestTokenRef.current
      })
    }
    // A poll unless a person asked: gesture-less navigation, a restore or a scope changed under the
    // panel is one; a host pick, or a click into that host's workspace (the RPC gesture rule), isn't.
    void refresh({
      force: false,
      reuseLoadedDepth: true,
      poll: !isAiVaultScopeListAskedByPerson(executionHostScope)
    })
  }, [associations, executionHostScope, pending, refresh, scanScopeKey])

  useAiVaultPartialSessions({
    executionHostScope,
    mountedRef,
    refreshInFlightRef,
    executionHostScopeRef,
    sessionLimitRef,
    scopeOnlyRef,
    shownRef,
    partialStateRef,
    currentLocalScanKey,
    currentScanScopeKey,
    applyScan
  })

  useEffect(
    () =>
      associations.subscribe(() => {
        publicationGateRef.current.cancel()
        conditionalSnapshotRef.current = null
        void refresh({ background: true, force: false, poll: true })
      }),
    [associations, refresh]
  )

  // Retry relay-readiness errors and unreachable runtime hosts on host events; otherwise startup/reconnect failures persist.
  useAiVaultSessionHostRefreshEvents(error, refresh, shown?.runtimeHostIssueContacts)

  useAiVaultNewSessionRescan(refresh)

  // A stale list keeps the scope pending, so it shows as refreshing until the rescan answers.
  const scopePending =
    (scan?.scopeKey !== scanScopeKey || scan?.stale === true) && terminalScopeKey !== scanScopeKey
  return {
    error,
    loading: loading || scopePending,
    refreshing: refreshing || scopePending,
    scopePending,
    refresh,
    scanResult: shown?.result ?? null,
    sessions: shown?.result.sessions ?? EMPTY_AI_VAULT_SESSIONS,
    loadedSessionLimit: shown?.limit ?? null
  }
}
