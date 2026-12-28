import { useCallback, useRef, useState } from 'react'
import {
  afterAiVaultSessionRemoval,
  type AiVaultListResult,
  type AiVaultSession
} from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import { reuseAiVaultListResult } from '../session-list/ai-vault-session-identity'
import type { AiVaultSessionLimit } from '@/lib/agent-session/history/ai-vault-session-limit'
import {
  collectRuntimeHostIssueContacts,
  readRuntimeHostContactsInScope,
  sameRuntimeHostContacts,
  type RuntimeHostContacts
} from '../scope/ai-vault-host-scope'
import type { AiVaultSessionListRequest } from '@/lib/agent-session/history/ai-vault-session-list-request'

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

export function useAppliedAiVaultScan(initialScan?: () => AiVaultAppliedScan | null): {
  scan: AiVaultAppliedScan | null
  applyScan: (applied: AiVaultAppliedScan, onApplied?: (result: AiVaultListResult) => void) => void
  removeDeletedSessions: (scopeKey: string, matches: (session: AiVaultSession) => boolean) => void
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
  const removeDeletedSessions = useCallback(
    (scopeKey: string, matches: (session: AiVaultSession) => boolean) => {
      // A newer list or another deletion may already be accepted but not yet rendered.
      const current = acceptedScanRef.current
      if (current?.scopeKey !== scopeKey || !current.result.sessions.some(matches)) {
        return
      }
      const sessions = current.result.sessions.filter((session) => !matches(session))
      applyScan({ ...current, result: afterAiVaultSessionRemoval(current.result, sessions) })
    },
    [applyScan]
  )
  return { scan, applyScan, removeDeletedSessions }
}
