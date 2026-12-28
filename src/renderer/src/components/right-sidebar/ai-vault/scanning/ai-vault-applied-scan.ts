import { useCallback, useRef, useState } from 'react'
import type { AiVaultListResult } from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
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
  /** True only for a fresh scan result, never for a cached replay or stale fallback. */
  scanned?: true
  /** Request-time contact of the runtime hosts this panel's scan could not reach; absent for a list it did not scan. */
  runtimeHostIssueContacts?: RuntimeHostContacts
}

export function authoritativeAiVaultScan(
  shown: AiVaultAppliedScan | null,
  scanScopeKey: string,
  error: string | null
): AiVaultListResult | null {
  return shown !== null &&
    shown.scanned === true &&
    shown.scopeKey === scanScopeKey &&
    shown.stale !== true &&
    error === null &&
    shown.result.cancelled !== true &&
    shown.result.scannedAt !== ''
    ? shown.result
    : null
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
          scanned: true,
          runtimeHostIssueContacts: collectRuntimeHostIssueContacts(result, contactsAtRequest)
        }
      : { ...scan, result }
}

/** Preserve scan identity on unchanged republication while still promoting cached replays to fresh scans. */
export function resolveNextAppliedAiVaultScan(
  previous: AiVaultAppliedScan | null,
  applied: AiVaultAppliedScan
): AiVaultAppliedScan {
  const result = reuseAiVaultListResult(previous?.result ?? null, applied.result)
  return previous !== null &&
    previous.result === result &&
    previous.limit === applied.limit &&
    previous.scopeKey === applied.scopeKey &&
    previous.stale === applied.stale &&
    previous.scanned === applied.scanned &&
    sameRuntimeHostContacts(previous.runtimeHostIssueContacts, applied.runtimeHostIssueContacts)
    ? previous
    : { ...applied, result }
}

export function useAppliedAiVaultScan(initialScan?: () => AiVaultAppliedScan | null): {
  scan: AiVaultAppliedScan | null
  applyScan: (applied: AiVaultAppliedScan, onApplied?: (result: AiVaultListResult) => void) => void
} {
  const [scan, setScan] = useState<AiVaultAppliedScan | null>(initialScan ?? null)
  const acceptedScanRef = useRef(scan)
  const applyScan = useCallback(
    (applied: AiVaultAppliedScan, onApplied?: (result: AiVaultListResult) => void) => {
      const next = resolveNextAppliedAiVaultScan(acceptedScanRef.current, applied)
      acceptedScanRef.current = next
      setScan(next)
      onApplied?.(next.result)
    },
    []
  )
  return { scan, applyScan }
}
