import {
  isAiVaultScanCancelledError,
  type AiVaultListArgs,
  type AiVaultListResult
} from '../../../shared/ai-vault/contracts/ai-vault-types'
import {
  abandonRemoteSessionScanOnCancel,
  throwIfAiVaultScanCancelled
} from '../scan-lifecycle/ai-vault-scan-cancellation'
import { aiVaultScanIssueResult } from '../listing/session-list-results'

export type RuntimeAiVaultHostInfo = {
  environmentId: string
  executionHostId: `runtime:${string}`
  /** The saved environment's own record of how it is reached; picks the all-hosts scan budget. */
  connectionDependency?: 'ssh-tunnel'
}

export type RuntimeAiVaultScanOptions = {
  timeoutMs?: number
  responseTimeoutMs?: number
  signal?: AbortSignal
  /** An automatic refresh: sent as a poll, so it never wakes or keeps awake an idle host. */
  background?: boolean
  /** A person's list of this one host: it may start the host if Orca stopped it idle. */
  wake?: boolean
}

export type RuntimeAiVaultScanner = (
  environmentId: string,
  args: AiVaultListArgs,
  options?: RuntimeAiVaultScanOptions
) => Promise<AiVaultListResult>

/** Degrade host failures to issues; cancellation still propagates. */
export async function scanRuntimeAiVaultSessions(args: {
  hostInfo: RuntimeAiVaultHostInfo
  scanner: RuntimeAiVaultScanner | undefined
  listArgs?: AiVaultListArgs
  options?: RuntimeAiVaultScanOptions
}): Promise<AiVaultListResult> {
  const signal = args.options?.signal
  throwIfAiVaultScanCancelled(signal)
  if (!args.scanner) {
    return runtimeScanIssueResult(
      args.hostInfo,
      'Agent Session History is not available for this execution host.'
    )
  }
  try {
    return await abandonRemoteSessionScanOnCancel(
      args.scanner(
        args.hostInfo.environmentId,
        runtimeScanArgs(args.hostInfo, args.listArgs),
        // The renderer's automatic refreshes reach each host as polls, never as a use of it.
        runtimeScanIntent(args.listArgs, args.options)
      ),
      signal
    )
  } catch (error) {
    // RPC rejections keep the message but lose Error.name, so classify on both.
    if (isAiVaultScanCancelledError(error)) {
      throw error
    }
    return runtimeScanIssueResult(
      args.hostInfo,
      error instanceof Error ? error.message : 'Remote Orca server is unavailable.'
    )
  }
}

// Omit absent optional keys rather than sending undefined through the RPC schema.
function runtimeScanArgs(
  hostInfo: RuntimeAiVaultHostInfo,
  listArgs: AiVaultListArgs | undefined
): AiVaultListArgs {
  const scanArgs: AiVaultListArgs = { executionHostScope: hostInfo.executionHostId }
  if (listArgs?.afterFingerprint !== undefined) {
    scanArgs.afterFingerprint = listArgs.afterFingerprint
  }
  if (listArgs?.limit !== undefined) {
    scanArgs.limit = listArgs.limit
  }
  if (listArgs?.unlimited !== undefined) {
    scanArgs.unlimited = listArgs.unlimited
  }
  if (listArgs?.force !== undefined) {
    scanArgs.force = listArgs.force
  }
  if (listArgs?.scopePaths !== undefined) {
    scanArgs.scopePaths = listArgs.scopePaths
  }
  if (listArgs?.scopeOnly === true) {
    scanArgs.scopeOnly = true
    if (listArgs.scopeWorkspaceId !== undefined) {
      scanArgs.scopeWorkspaceId = listArgs.scopeWorkspaceId
    }
    if (listArgs.scopeWorkspacePriorIds !== undefined) {
      scanArgs.scopeWorkspacePriorIds = listArgs.scopeWorkspacePriorIds
    }
    if (listArgs.scopeWorkspaceSharesPath === true) {
      scanArgs.scopeWorkspaceSharesPath = true
    }
  }
  if (listArgs?.includeAntigravityIdeSessions === true) {
    scanArgs.includeAntigravityIdeSessions = true
  }
  if (listArgs?.includeArchived === true) {
    scanArgs.includeArchived = true
  }
  return scanArgs
}

function runtimeScanIssueResult(
  hostInfo: RuntimeAiVaultHostInfo,
  message: string
): AiVaultListResult {
  return aiVaultScanIssueResult({
    executionHostId: hostInfo.executionHostId,
    path: hostInfo.environmentId,
    message
  })
}

/** A poll never wakes the host; a person's list of it may. A poll wins over a wake. */
function runtimeScanIntent(
  listArgs: AiVaultListArgs | undefined,
  options: RuntimeAiVaultScanOptions | undefined
): RuntimeAiVaultScanOptions | undefined {
  if (listArgs?.background === true) {
    return { ...options, background: true }
  }
  return listArgs?.wake === true ? { ...options, wake: true } : options
}
