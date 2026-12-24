import {
  listAiVaultSessions as listCachedLocalAiVaultSessions,
  AiVaultLocalScanError,
  aiVaultSessionListCacheGeneration
} from '../../ai-vault/listing/cached-session-list'
import { historySourceToken } from '../../ai-vault/listing/ai-vault-history-source'
import { isCarriedWslSession } from '../../ai-vault/listing/ai-vault-wsl-session-carryover'
import { aiVaultScanIssueResult } from '../../ai-vault/listing/session-list-results'
import { classifyAiVaultScanError } from '../../../shared/ai-vault/scanning/ai-vault-scan-error-message'
import {
  isAiVaultScanCancelledError,
  type AiVaultListArgs,
  type AiVaultListResult
} from '../../../shared/ai-vault/contracts/ai-vault-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'

// Like remote failures, local scanner/cache/WSL failures must degrade to issues without discarding healthy hosts.
export async function scanLocalAiVaultSessionsAsIssue(
  args: AiVaultListArgs | undefined,
  signal: AbortSignal | undefined
): Promise<AiVaultListResult> {
  try {
    const historyGeneration = aiVaultSessionListCacheGeneration()
    const result = await listCachedLocalAiVaultSessions(args, { signal })
    return {
      ...result,
      sessions: result.sessions.map((session) => ({
        ...session,
        historyToken: isCarriedWslSession(session)
          ? undefined
          : historySourceToken(historyGeneration, session, session.filePath)
      }))
    }
  } catch (error) {
    if (isAiVaultScanCancelledError(error)) {
      throw error
    }
    // Keep raw supervision details in logs; show an actionable host issue.
    const raw = error instanceof Error ? error.message : 'Local session scan failed.'
    console.error('[ai-vault] local session scan failed:', raw)
    const result = aiVaultScanIssueResult({
      executionHostId: LOCAL_EXECUTION_HOST_ID,
      path: 'this computer',
      ...classifyAiVaultScanError(raw)
    })
    return error instanceof AiVaultLocalScanError ? { ...result, scanId: error.scanId } : result
  }
}
