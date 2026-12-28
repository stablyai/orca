import type {
  AiVaultListArgs,
  AiVaultListResult
} from '../../../../../shared/ai-vault/contracts/ai-vault-types'
import {
  parseRoutableExecutionHostId,
  type ExecutionHostScope
} from '../../../../../shared/execution-host/execution-host'
import type { AiVaultSessionLimit } from './ai-vault-session-limit'
import {
  aiVaultSessionResultCacheKey,
  cacheAiVaultSessionResult,
  filterDeletedAiVaultSessions,
  readCachedAiVaultSessionResult,
  readLastAiVaultSessionResult,
  subscribeAiVaultSessionDeletions
} from './ai-vault-session-result-cache'
import { recentTitleDeletions, type TitleDeletion } from './ai-vault-session-title-replay'
import type { SavedAiVaultSessionList } from './ai-vault-saved-session-lists'

/** Match panel requests so readers share host/renderer caches instead of evicting one another. */
export type AiVaultSessionListRequest = {
  scopePaths: readonly string[]
  /** Workspace and Project list only their own sessions; All and the tab move lookup leave it off. */
  scopeOnly?: boolean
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
      request.scopeOnly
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
      request.scopeOnly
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
      request.scopeOnly
    ),
    executionHostScope: request.executionHostScope,
    limit: request.sessionLimit,
    scopePaths: request.scopePaths,
    scopeOnly: request.scopeOnly,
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
  // A web list cannot be cancelled and may still replay the pre-delete snapshot.
  const relevant = (item: TitleDeletion) =>
    !item.host || request.executionHostScope === 'all' || request.executionHostScope === item.host
  const atDispatch = recentTitleDeletions().filter(relevant)
  const deleted: TitleDeletion[] = []
  const unsubscribe = subscribeAiVaultSessionDeletions((_, item) => {
    if (!relevant(item)) {
      return
    }
    item.pending++
    deleted.push(item)
  })
  try {
    const result = await requestSessionList(request, options, atDispatch, previous)
    return filterDeletedAiVaultSessions(
      aiVaultSessionResultCacheKey(
        request.executionHostScope,
        request.scopePaths,
        request.scopeOnly
      ),
      result,
      deleted,
      atDispatch,
      options.force === true
    )
  } finally {
    unsubscribe()
    for (const item of deleted) {
      item.pending--
    }
  }
}

async function requestSessionList(
  request: AiVaultSessionListRequest,
  options: AiVaultSessionListOptions,
  atDispatch: readonly TitleDeletion[],
  previous?: AiVaultConditionalSnapshot
): Promise<AiVaultListResult> {
  const args = aiVaultSessionListArgs(request, options)
  if (
    atDispatch.some(({ host, freshFrom }) => host && host !== 'local' && freshFrom === undefined)
  ) {
    args.captureRemoteScanOrder = true
  }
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
    const fullArgs = aiVaultSessionListArgs(request, options)
    if (args.captureRemoteScanOrder) {
      fullArgs.captureRemoteScanOrder = true
    }
    const full = await window.api.aiVault.listSessions(fullArgs)
    if (full.unchanged) {
      throw new Error('Session refresh did not return the requested full history')
    }
    return full
  }
  return {
    ...previous.result,
    scannedAt: result.scannedAt,
    fingerprint: result.fingerprint,
    remoteChatProjections: result.remoteChatProjections,
    remoteScanIds: result.remoteScanIds,
    remoteScanBefore: result.remoteScanBefore
  }
}
