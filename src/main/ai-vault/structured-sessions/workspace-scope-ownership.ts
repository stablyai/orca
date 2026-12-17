import { createAiVaultScopeCwdMatcher } from '../../../shared/ai-vault/scanning/ai-vault-scope-cwd-match'
import {
  aiVaultSessionMatchesWorkspaceScope,
  aiVaultWorkspaceOwnerMatchesId,
  type AiVaultWorkspaceScopeOwner
} from '../../../shared/ai-vault/session-display/ai-vault-workspace-scope-filter'
import type { AiVaultListResult } from '../../../shared/ai-vault/contracts/ai-vault-types'
import type { AiVaultSearchResponse } from '../../../shared/ai-vault/search/ai-vault-search-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { listStructuredProviderSessionOwnership } from '../../native-chat/agent-session-wire/host/structured-provider-session-ownership'
import { structuredAgentRuntimeMetadata } from '../../runtime/agent-session/installation/structured-agent-runtime-metadata'

/** Precompute `"agent\0sessionId"` keys owned by `owner` on this host so background scans can pre-filter shared directories before hitting limits. */
export function listWorkspaceOwnedSessionKeys(
  owner: Pick<AiVaultWorkspaceScopeOwner, 'worktreeId' | 'priorWorktreeIds'>
): string[] | null {
  const store = getStructuredAgentSessionHost()?.deps.store
  if (!store) {
    return null
  }
  const ownedChats = store
    .listConversations()
    .filter(
      (view) =>
        view.location.executionHostId === LOCAL_EXECUTION_HOST_ID &&
        aiVaultWorkspaceOwnerMatchesId(owner, view.location.workspaceId)
    )
  const keys = new Set<string>()
  for (const ownership of listStructuredProviderSessionOwnership(ownedChats)) {
    for (const agent of structuredAgentRuntimeMetadata(ownership.provider)?.sessionHistory
      .rowAgents ?? []) {
      keys.add(`${agent}\0${ownership.providerSessionId}`)
    }
  }
  for (const view of ownedChats) {
    for (const agent of structuredAgentRuntimeMetadata(view.provider)?.sessionHistory.rowAgents ??
      []) {
      keys.add(`${agent}\0${view.sessionId}`)
    }
  }
  return [...keys]
}

export function workspaceScopeOwnerFromListArgs(args?: {
  scopeOnly?: boolean
  scopeWorkspaceId?: string
  scopeWorkspacePriorIds?: readonly string[]
  scopeWorkspaceSharesPath?: boolean
}): AiVaultWorkspaceScopeOwner | null {
  if (args?.scopeOnly !== true || !args.scopeWorkspaceId) {
    return null
  }
  return {
    worktreeId: args.scopeWorkspaceId,
    ...(args.scopeWorkspacePriorIds?.length
      ? { priorWorktreeIds: args.scopeWorkspacePriorIds }
      : {}),
    ...(args.scopeWorkspaceSharesPath === true ? { sharesPath: true } : {})
  }
}

/** Narrow projected list rows to `owner` when Workspace scope is active, keeping `hiddenRowCount` accurate for Show more. */
export function filterProjectedAiVaultSessionsByWorkspaceOwner(
  result: AiVaultListResult,
  owner: AiVaultWorkspaceScopeOwner | null | undefined,
  scopePaths: readonly string[] = []
): AiVaultListResult {
  if (!owner?.worktreeId) {
    return result
  }
  const matchesCwd = scopePaths.length > 0 ? createAiVaultScopeCwdMatcher(scopePaths) : () => true
  const sessions = result.sessions.filter((session) =>
    aiVaultSessionMatchesWorkspaceScope(session, matchesCwd, owner)
  )
  const hidden = result.sessions.length - sessions.length
  if (hidden === 0) {
    return result
  }
  return {
    ...result,
    sessions,
    hiddenRowCount: (result.hiddenRowCount ?? 0) + hidden
  }
}

/** Enforce `owner` on projected Workspace-scoped search hits after chat ownership attribution runs. */
export function filterProjectedSearchHitsByWorkspaceOwner(
  response: AiVaultSearchResponse,
  owner: AiVaultWorkspaceScopeOwner | null | undefined
): AiVaultSearchResponse {
  if (!owner?.worktreeId || response.kind !== 'results') {
    return response
  }
  const hits = response.hits.filter((hit) =>
    aiVaultSessionMatchesWorkspaceScope(
      {
        cwd: hit.cwd,
        filePath: hit.source.filePath ?? '',
        structuredSession: hit.structuredSession
      },
      () => true,
      owner
    )
  )
  return hits.length === response.hits.length ? response : { ...response, hits }
}
