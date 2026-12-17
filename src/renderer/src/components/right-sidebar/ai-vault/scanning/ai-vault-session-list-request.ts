import type {
  AiVaultListArgs,
  AiVaultListResult
} from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import {
  aiVaultWorkspaceScopeListArgs,
  type AiVaultWorkspaceScopeOwner
} from '../../../../../../shared/ai-vault/session-display/ai-vault-workspace-scope-filter'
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

/** Match panel requests so readers share host/renderer caches instead of evicting one another. */
export type AiVaultSessionListRequest = {
  scopePaths: readonly string[]
  /** Workspace and Project list only their own sessions; All and the tab move lookup leave it off. */
  scopeOnly?: boolean
  scopeWorkspaceOwner?: AiVaultWorkspaceScopeOwner | null
  executionHostScope: ExecutionHostScope
  sessionLimit: AiVaultSessionLimit
}

/** `poll`: a list nobody asked for (focus, gesture-less navigation); it never wakes a host. */
type AiVaultSessionListOptions = { force?: boolean; poll?: boolean; requestToken: string }

export function aiVaultSessionListArgs(
  request: AiVaultSessionListRequest,
  options: AiVaultSessionListOptions
): AiVaultListArgs {
  return {
    includeAntigravityIdeSessions: true,
    limit: request.sessionLimit === 'unlimited' ? undefined : request.sessionLimit,
    unlimited: request.sessionLimit === 'unlimited',
    scopePaths: request.scopePaths,
    ...(request.scopeOnly === true ? { scopeOnly: true } : {}),
    ...(request.scopeOnly === true
      ? aiVaultWorkspaceScopeListArgs(request.scopeWorkspaceOwner)
      : {}),
    executionHostScope: request.executionHostScope,
    force: options.force,
    // A list that isn't a poll is a person's (Refresh, a host pick): it may start an idle host.
    ...(options.poll === true
      ? { background: true }
      : options.poll === false
        ? { wake: true }
        : {}),
    requestToken: options.requestToken
  }
}

export function readCachedAiVaultSessionList(
  request: AiVaultSessionListRequest
): AiVaultListResult | null {
  return readCachedAiVaultSessionResult({
    key: aiVaultSessionResultCacheKey(
      request.executionHostScope,
      request.scopePaths,
      request.scopeOnly,
      request.scopeWorkspaceOwner
    ),
    limit: request.sessionLimit,
    scopePaths: request.scopePaths
  })
}

export function readLastAiVaultSessionList(
  request: AiVaultSessionListRequest
): Promise<SavedAiVaultSessionList | null> {
  return readLastAiVaultSessionResult({
    key: aiVaultSessionResultCacheKey(
      request.executionHostScope,
      request.scopePaths,
      request.scopeOnly,
      request.scopeWorkspaceOwner
    ),
    limit: request.sessionLimit,
    scopePaths: request.scopePaths
  })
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
      request.scopeOnly,
      request.scopeWorkspaceOwner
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
  options: AiVaultSessionListOptions,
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
