import type {
  AiVaultListArgs,
  AiVaultListResult
} from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import {
  parseRoutableExecutionHostId,
  type ExecutionHostScope
} from '../../../../../../shared/execution-host/execution-host'
import type { AiVaultSessionLimit } from '../session-list/ai-vault-session-limit'
import {
  aiVaultSessionResultCacheKey,
  cacheAiVaultSessionResult,
  readCachedAiVaultSessionResult,
  readLastAiVaultSessionResult
} from './ai-vault-session-result-cache'
import type { SavedAiVaultSessionList } from './ai-vault-saved-session-lists'

import {
  getRuntimeEnvironmentRevision,
  resolveContinuedRuntimeEnvironmentRevision
} from '@/runtime/rpc/environment-revisions/runtime-environment-revision'

function pairedRows(result: AiVaultListResult): AiVaultListResult {
  const sessions = result.sessions.filter((row) => {
    const host = parseRoutableExecutionHostId(row.executionHostId)
    if (host?.kind !== 'runtime') {
      return true
    }
    const current = getRuntimeEnvironmentRevision(host.environmentId)
    return (
      current !== undefined &&
      row.hostPairingRevision !== undefined &&
      resolveContinuedRuntimeEnvironmentRevision(host.environmentId, row.hostPairingRevision) ===
        current
    )
  })
  return sessions.length === result.sessions.length
    ? result
    : { ...result, sessions, sessionIndex: undefined, fingerprint: undefined }
}

/** Match panel requests so readers share host/renderer caches instead of evicting one another. */
export type AiVaultSessionListRequest = {
  scopePaths: readonly string[]
  /** Workspace and Project list only their own sessions; All and the tab move lookup leave it off. */
  scopeOnly?: boolean
  executionHostScope: ExecutionHostScope
  sessionLimit: AiVaultSessionLimit
}

export function aiVaultSessionListArgs(
  request: AiVaultSessionListRequest,
  options: { force?: boolean; requestToken: string }
): AiVaultListArgs {
  return {
    includeAntigravityIdeSessions: true,
    limit: request.sessionLimit === 'unlimited' ? undefined : request.sessionLimit,
    unlimited: request.sessionLimit === 'unlimited',
    scopePaths: request.scopePaths,
    ...(request.scopeOnly === true ? { scopeOnly: true } : {}),
    executionHostScope: request.executionHostScope,
    force: options.force,
    requestToken: options.requestToken
  }
}

export function readCachedAiVaultSessionList(
  request: AiVaultSessionListRequest
): AiVaultListResult | null {
  const cached = readCachedAiVaultSessionResult({
    key: aiVaultSessionResultCacheKey(
      request.executionHostScope,
      request.scopePaths,
      request.scopeOnly
    ),
    limit: request.sessionLimit,
    scopePaths: request.scopePaths
  })
  return cached ? pairedRows(cached) : null
}

export async function readLastAiVaultSessionList(
  request: AiVaultSessionListRequest
): Promise<SavedAiVaultSessionList | null> {
  const saved = await readLastAiVaultSessionResult({
    key: aiVaultSessionResultCacheKey(
      request.executionHostScope,
      request.scopePaths,
      request.scopeOnly
    ),
    limit: request.sessionLimit,
    scopePaths: request.scopePaths
  })
  return saved ? { ...saved, result: pairedRows(saved.result) } : null
}

export function cacheAiVaultSessionList(
  request: AiVaultSessionListRequest,
  result: AiVaultListResult,
  options: { replaceHostEntries: boolean }
): void {
  cacheAiVaultSessionResult({
    key: aiVaultSessionResultCacheKey(
      request.executionHostScope,
      request.scopePaths,
      request.scopeOnly
    ),
    executionHostScope: request.executionHostScope,
    limit: request.sessionLimit,
    scopePaths: request.scopePaths,
    result,
    replaceHostEntries: options.replaceHostEntries
  })
}

export type AiVaultConditionalSnapshot = { fingerprint: string; result: AiVaultListResult }

export async function refreshAiVaultSessionList(
  request: AiVaultSessionListRequest,
  options: { force?: boolean; requestToken: string },
  previous?: AiVaultConditionalSnapshot
): Promise<AiVaultListResult> {
  const args = aiVaultSessionListArgs(request, options)
  if (
    request.sessionLimit !== 'unlimited' &&
    parseRoutableExecutionHostId(request.executionHostScope)?.kind === 'runtime'
  ) {
    args.afterFingerprint = previous?.fingerprint ?? null
  }
  const result = await window.api.aiVault.listSessions(args)
  if (!result.unchanged) {
    return result
  }
  if (
    !previous ||
    typeof args.afterFingerprint !== 'string' ||
    result.fingerprint !== args.afterFingerprint
  ) {
    const full = await window.api.aiVault.listSessions(aiVaultSessionListArgs(request, options))
    if (full.unchanged) {
      throw new Error('Session refresh did not return the requested full history')
    }
    return full
  }
  return { ...previous.result, scannedAt: result.scannedAt, fingerprint: result.fingerprint }
}
