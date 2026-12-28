import {
  AI_VAULT_HOST_LEG_CACHE_TTL_MS,
  afterAiVaultSessionRemoval,
  AI_VAULT_SINGLE_HOST_LIST_TIMEOUT_MS,
  type AiVaultListResult
} from '../../../shared/ai-vault/contracts/ai-vault-types'
import { deletedChatSessionIds } from '../../../shared/agent-session/chat-deletion/orca-chat-delete'
import { toRuntimeExecutionHostId } from '../../../shared/execution-host/execution-host'
import type { RuntimeRpcResponse } from '../../../shared/remote-runtime/rpc/runtime-rpc-envelope'

let lastRemoteScanId = 0

export function currentRemoteScanId(): number {
  return lastRemoteScanId
}

export function nextRemoteScanId(): number {
  return ++lastRemoteScanId
}

// The cache belongs to main. A window first opened after a delete never heard
// the broadcast, but can still read another window's pre-delete scan.
const deletedThrough = new Map<string, number>()

export function observeRemoteChatDelete(
  args: {
    selector: string
    method: string
    params?: unknown
    expectedEnvironmentPairingRevision?: number
  },
  response: RuntimeRpcResponse<unknown>
): void {
  if (args.method !== 'agentSession.delete' || !response.ok || !lastRemoteScanId) {
    return
  }
  const { params, expectedEnvironmentPairingRevision: revision } = args
  const { result } = response
  if (
    !params ||
    typeof params !== 'object' ||
    !('sessionId' in params) ||
    typeof params.sessionId !== 'string' ||
    !Number.isSafeInteger(revision) ||
    !result ||
    typeof result !== 'object' ||
    !('outcome' in result) ||
    !(
      result.outcome === 'deleted' ||
      (result.outcome === 'refused' && 'reason' in result && result.reason === 'not-found')
    )
  ) {
    return
  }
  const hostId = toRuntimeExecutionHostId(args.selector)
  const ids =
    result.outcome === 'deleted' ? deletedChatSessionIds(params.sessionId, result) : undefined
  const keys = (ids ?? [params.sessionId]).map((id) => JSON.stringify([hostId, revision, id]))
  const through = lastRemoteScanId
  for (const key of keys) {
    deletedThrough.set(key, through)
  }
  // A running leg can enter both the per-host and combined caches before expiring.
  setTimeout(
    () => {
      for (const key of keys) {
        if (deletedThrough.get(key) === through) {
          deletedThrough.delete(key)
        }
      }
    },
    AI_VAULT_SINGLE_HOST_LIST_TIMEOUT_MS + 2 * AI_VAULT_HOST_LEG_CACHE_TTL_MS
  ).unref()
}

export function omitDeletedRemoteChats(result: AiVaultListResult): AiVaultListResult {
  const scans = result.remoteScanIds
  if (!scans || !deletedThrough.size) {
    return result
  }
  const retired: NonNullable<AiVaultListResult['retiredRemoteRows']> = []
  const sessions = result.sessions.filter((row, index) => {
    const { executionHostId, structuredSession, hostPairingRevision } = row
    const scan = scans[executionHostId]
    if (scan === undefined || !structuredSession || hostPairingRevision === undefined) {
      return true
    }
    const key = JSON.stringify([executionHostId, hostPairingRevision, structuredSession.sessionId])
    const through = deletedThrough.get(key)
    if (through === undefined || scan > through) {
      return true
    }
    retired.push({ index, executionHostId })
    return false
  })
  return retired.length
    ? { ...afterAiVaultSessionRemoval(result, sessions), retiredRemoteRows: retired }
    : result
}
