import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import type { AiVaultRefreshArgs } from './ai-vault-pending-refresh'
import type {
  AiVaultListResult,
  AiVaultSession
} from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import { reuseAiVaultListResult } from '../session-list/ai-vault-session-identity'
import type { AiVaultSessionLimit } from '../session-list/ai-vault-session-limit'
import {
  collectRuntimeHostIssueContacts,
  readRuntimeHostContactsInScope,
  sameRuntimeHostContacts,
  type RuntimeHostContacts
} from '../scope/ai-vault-host-scope'
import { onAiVaultSessionForgotten } from './ai-vault-session-result-cache'
import type { AiVaultSessionListRequest } from './ai-vault-session-list-request'

export type AiVaultSessionRefreshResult = {
  error: string | null
  loading: boolean
  scopePending: boolean
  refresh: (args?: AiVaultRefreshArgs) => Promise<void>
  scanResult: AiVaultListResult | null
  sessions: readonly AiVaultSession[]
  /** The depth the sessions on screen came from, which trails the selected one during a rescan. */
  loadedSessionLimit: AiVaultSessionLimit | null
}

// Keep the result paired with the request that produced it through deferred publication.
export type AiVaultAppliedScan = {
  result: AiVaultListResult
  limit: AiVaultSessionLimit
  scopeKey: string
  /** Workspace and Project rows hold only that scope, so they never stand in for another one. */
  scopeOnly: boolean
  /** The scope's last list, shown until its rescan answers. */
  stale?: true
  /** Request-time contact of the runtime hosts this panel's scan could not reach; absent for a list it did not scan. */
  runtimeHostIssueContacts?: RuntimeHostContacts
}

/** Reads runtime host contact as a scan is requested and returns the builder for its applied scans; only its scanned list carries the contact. */
export function createAiVaultAppliedScanBuilder(
  scopeKey: string,
  request: Pick<AiVaultSessionListRequest, 'executionHostScope' | 'scopeOnly' | 'sessionLimit'>
): (result: AiVaultListResult, scanned: boolean) => AiVaultAppliedScan {
  const contactsAtRequest = readRuntimeHostContactsInScope(request.executionHostScope)
  const scan = { limit: request.sessionLimit, scopeKey, scopeOnly: request.scopeOnly === true }
  return (result, scanned) =>
    scanned
      ? {
          ...scan,
          result,
          runtimeHostIssueContacts: collectRuntimeHostIssueContacts(result, contactsAtRequest)
        }
      : { ...scan, result }
}

// A transient view has no cache entry to invalidate. A pre-delete scan may still publish.
function useTransientSessionDeletions(
  scan: AiVaultAppliedScan | null,
  enabled: boolean,
  refreshId: RefObject<number>
) {
  // A paired deletion carries no transcript identifiers. Hide the old snapshot, including
  // any scan already in flight, until a scan started after invalidation succeeds.
  const [invalidatedAt, setInvalidatedAt] = useState<number | null>(null)
  const invalidate = useCallback(() => setInvalidatedAt(refreshId.current), [refreshId])
  const [deleted, setDeleted] = useState<ReadonlyMap<string, number>>(() => new Map())
  useEffect(() => {
    if (!enabled) {
      return
    }
    return onAiVaultSessionForgotten((id) => {
      const at = refreshId.current
      setDeleted((previous) => new Map(previous).set(id, at))
    })
  }, [enabled, refreshId])

  const visible = useMemo(() => {
    if (!scan || !enabled || deleted.size === 0) {
      return scan
    }
    const sessions = scan.result.sessions.filter((row) => !deleted.has(row.id))
    return { ...scan, result: { ...scan.result, sessions } }
  }, [scan, enabled, deleted])

  // A full scan started after deletion may rediscover a legitimately restored transcript.
  const acceptScan = useCallback((id: number) => {
    setInvalidatedAt((at) => (at !== null && id > at ? null : at))
    setDeleted((previous) =>
      previous.size ? new Map([...previous].filter(([, at]) => at >= id)) : previous
    )
  }, [])
  return { visible: enabled && invalidatedAt !== null ? null : visible, acceptScan, invalidate }
}

export function useAppliedAiVaultScan(
  transient: boolean,
  refreshId: RefObject<number>,
  initialScan?: () => AiVaultAppliedScan | null
): {
  scan: AiVaultAppliedScan | null
  invalidate: () => void
  acceptScan: (id: number) => void
  applyScan: (applied: AiVaultAppliedScan, onApplied?: (result: AiVaultListResult) => void) => void
} {
  const [scan, setScan] = useState<AiVaultAppliedScan | null>(initialScan ?? null)
  const acceptedScanRef = useRef(scan)
  // Preserve identity on unchanged republication so React still bails out.
  const applyScan = useCallback(
    (applied: AiVaultAppliedScan, onApplied?: (result: AiVaultListResult) => void) => {
      const previous = acceptedScanRef.current
      const result = reuseAiVaultListResult(previous?.result ?? null, applied.result)
      const next =
        previous !== null &&
        previous.result === result &&
        previous.limit === applied.limit &&
        previous.scopeKey === applied.scopeKey &&
        previous.stale === applied.stale &&
        sameRuntimeHostContacts(previous.runtimeHostIssueContacts, applied.runtimeHostIssueContacts)
          ? previous
          : { ...applied, result }
      acceptedScanRef.current = next
      setScan(next)
      onApplied?.(result)
    },
    []
  )
  const { visible, acceptScan, invalidate } = useTransientSessionDeletions(
    scan,
    transient,
    refreshId
  )
  return { scan: visible, applyScan, acceptScan, invalidate }
}
