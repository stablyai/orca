import type {
  AiVaultListResult,
  AiVaultScanIssue,
  AiVaultSession
} from '../../../shared/ai-vault/contracts/ai-vault-types'
import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import type { AiVaultScanIssueText } from '../../../shared/ai-vault/scanning/ai-vault-scan-issue-copy'
import { currentRemoteScanId } from './remote-chat-history'
import { sessionSortTime } from '../parsing/session-scanner-accumulator'
import {
  requestedAiVaultSessionDepth,
  truncateAiVaultListResult
} from '../../../shared/ai-vault/scanning/ai-vault-session-depth'

export function aiVaultScanIssueResult({
  executionHostId,
  path,
  ...text
}: {
  executionHostId?: ExecutionHostId
  path: string
} & AiVaultScanIssueText): AiVaultListResult {
  return {
    sessions: [],
    issues: [
      {
        ...(executionHostId ? { executionHostId } : {}),
        agent: 'codex',
        kind: 'host',
        path,
        ...text
      }
    ],
    scannedAt: new Date().toISOString()
  }
}

// Cancelled scans keep the existing list instead of repainting with this empty body.
export function cancelledAiVaultListResult(): AiVaultListResult {
  const lastRemoteScanId = currentRemoteScanId()
  return {
    sessions: [],
    issues: [],
    scannedAt: new Date().toISOString(),
    cancelled: true,
    // Completed host legs can still be cached even when the combined request is cancelled.
    ...(lastRemoteScanId ? { remoteScanThrough: lastRemoteScanId } : {})
  }
}

// Restamp the shared host-local cache for runtime callers, preserving the scanner's session-ID recipe.
export function restampAiVaultListResult(
  result: AiVaultListResult,
  executionHostId: ExecutionHostId
): AiVaultListResult {
  return {
    sessions: result.sessions.map((session) =>
      session.executionHostId === executionHostId
        ? session
        : {
            ...session,
            executionHostId,
            id: `${executionHostId}:${session.agent}:${session.sessionId}:${session.filePath}`
          }
    ),
    ...(result.hiddenRowCount ? { hiddenRowCount: result.hiddenRowCount } : {}),
    issues: result.issues.map((issue) => ({ ...issue, executionHostId })),
    scannedAt: result.scannedAt
  }
}

export function mergeAiVaultListResults(
  results: readonly AiVaultListResult[],
  rawLimit: number | undefined,
  unlimited = false,
  scopePaths: readonly string[] = []
): AiVaultListResult {
  const depth = requestedAiVaultSessionDepth({ limit: rawLimit, unlimited })
  const byId = new Map<string, AiVaultSession>()
  const issues: AiVaultScanIssue[] = []
  const projections: AiVaultListResult['remoteChatProjections'] = {}
  const remoteScanIds: AiVaultListResult['remoteScanIds'] = {}
  let hiddenRowCount = 0
  for (const result of results) {
    for (const session of result.sessions) {
      byId.set(session.id, session)
    }
    Object.assign(projections, result.remoteChatProjections)
    Object.assign(remoteScanIds, result.remoteScanIds)
    issues.push(...result.issues)
    hiddenRowCount += result.hiddenRowCount ?? 0
  }
  return truncateAiVaultListResult(
    {
      sessions: [...byId.values()].sort(
        (left, right) => sessionSortTime(right) - sessionSortTime(left)
      ),
      ...(Object.keys(projections).length ? { remoteChatProjections: projections } : {}),
      ...(Object.keys(remoteScanIds).length ? { remoteScanIds } : {}),
      ...(hiddenRowCount > 0 ? { hiddenRowCount } : {}),
      issues,
      // Reuse accepted scan times so unchanged host results cannot fabricate freshness.
      scannedAt: latestAiVaultScannedAt(results)
    },
    depth,
    scopePaths
  )
}

function latestAiVaultScannedAt(results: readonly AiVaultListResult[]): string {
  const nowMs = Date.now()
  let latestMs = Number.NEGATIVE_INFINITY
  for (const result of results) {
    const stampMs = Date.parse(result.scannedAt)
    // Reject invalid or future remote clocks; compare instants because ISO spellings can sort differently.
    if (Number.isNaN(stampMs) || stampMs > nowMs) {
      continue
    }
    latestMs = Math.max(latestMs, stampMs)
  }
  // Canonicalize equal instants so host enumeration order cannot change the merged stamp.
  return new Date(latestMs === Number.NEGATIVE_INFINITY ? nowMs : latestMs).toISOString()
}
