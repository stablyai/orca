import { startTransition, useEffect, type RefObject } from 'react'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostScope
} from '../../../../../../shared/execution-host/execution-host'
import type {
  AiVaultListResult,
  AiVaultSession
} from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import type { AiVaultAppliedScan } from './ai-vault-applied-scan'
import type { AiVaultSessionLimit } from '../session-list/ai-vault-session-limit'

export type PartialSessionsState = {
  scanKey: string
  scanId: string
  byId: Map<string, AiVaultSession>
  sortMsById: Map<string, number>
}

export function useAiVaultPartialSessions(args: {
  executionHostScope: ExecutionHostScope
  mountedRef: RefObject<boolean>
  refreshInFlightRef: RefObject<boolean>
  executionHostScopeRef: RefObject<ExecutionHostScope>
  sessionLimitRef: RefObject<AiVaultSessionLimit>
  scopeOnlyRef: RefObject<boolean>
  shownRef: RefObject<AiVaultAppliedScan | null>
  partialStateRef: RefObject<PartialSessionsState | null>
  currentLocalScanKey: () => string
  currentScanScopeKey: () => string
  applyScan: (next: AiVaultAppliedScan, onApplied?: (applied: AiVaultListResult) => void) => void
}): void {
  const {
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
  } = args

  useEffect(() => {
    if (executionHostScope !== LOCAL_EXECUTION_HOST_ID) {
      return
    }
    const subscribe = window.api.aiVault.onScanPartialSessions
    if (!subscribe) {
      return
    }
    return subscribe((update) => {
      if (
        !mountedRef.current ||
        !refreshInFlightRef.current ||
        executionHostScopeRef.current !== LOCAL_EXECUTION_HOST_ID ||
        update.sessions.length === 0 ||
        update.scanKey !== currentLocalScanKey()
      ) {
        return
      }
      const activeScopeKey = currentScanScopeKey()
      const selectedLimit = sessionLimitRef.current
      const activeScopeOnly = scopeOnlyRef.current
      // Keep already-displayed cached, saved, or fallback rows intact until the authoritative result arrives.
      if (
        shownRef.current &&
        shownRef.current.result.sessions.length > 0 &&
        shownRef.current.result.scannedAt !== ''
      ) {
        partialStateRef.current = null
        return
      }
      let state = partialStateRef.current
      if (!state || state.scanKey !== update.scanKey || state.scanId !== update.scanId) {
        state = {
          scanKey: update.scanKey,
          scanId: update.scanId,
          byId: new Map(),
          sortMsById: new Map()
        }
        partialStateRef.current = state
      }
      let changed = false
      for (const session of update.sessions) {
        if (state.byId.get(session.id) !== session) {
          state.byId.set(session.id, session)
          state.sortMsById.set(session.id, partialSessionSortMs(session))
          changed = true
        }
      }
      if (!changed) {
        return
      }
      const sortMsById = state.sortMsById
      const sorted = [...state.byId.values()].sort(
        (left, right) => (sortMsById.get(right.id) ?? 0) - (sortMsById.get(left.id) ?? 0)
      )
      const cap = activeScopeOnly && selectedLimit !== 'unlimited' ? selectedLimit : null
      const sessions = cap !== null ? sorted.slice(0, cap) : sorted
      if (cap !== null && sorted.length > cap) {
        state.byId = new Map(sessions.map((session) => [session.id, session]))
        state.sortMsById = new Map(
          sessions.map((session) => [session.id, sortMsById.get(session.id) ?? 0])
        )
      }
      startTransition(() => {
        if (
          mountedRef.current &&
          refreshInFlightRef.current &&
          currentScanScopeKey() === activeScopeKey
        ) {
          applyScan({
            result: { sessions, issues: [], scannedAt: '' },
            limit: selectedLimit,
            scopeKey: activeScopeKey,
            scopeOnly: activeScopeOnly,
            stale: true
          })
        }
      })
    })
  }, [
    applyScan,
    currentLocalScanKey,
    currentScanScopeKey,
    executionHostScope,
    executionHostScopeRef,
    mountedRef,
    partialStateRef,
    refreshInFlightRef,
    scopeOnlyRef,
    sessionLimitRef,
    shownRef
  ])
}

function partialSessionSortMs(session: AiVaultSession): number {
  const value = session.updatedAt ?? session.createdAt ?? session.modifiedAt
  const parsed = Date.parse(value)
  return Number.isNaN(parsed) ? 0 : parsed
}
