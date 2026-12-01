import { localAiVaultScanRoots } from '../discovery/ai-vault-scan-roots'
import type { SessionSearchHostScope } from '../../ai-vault-search/session-search-service'
import { fork, type ChildProcess } from 'node:child_process'
import { access } from 'node:fs/promises'
import { totalmem } from 'node:os'
import { join } from 'node:path'
import type {
  AiVaultSearchRequest,
  AiVaultSearchResponse,
  AiVaultSearchStatus
} from '../../../shared/ai-vault/search/ai-vault-search-types'
import type {
  AiVaultListResult,
  AiVaultSubagentListResult,
  AiVaultFirstUserPromptResult as ReadAiVaultFirstUserPromptResult
} from '../../../shared/ai-vault/contracts/ai-vault-types'
import type {
  AiVaultSessionTitleRequest,
  AiVaultSessionTitlesResult
} from '../../../shared/ai-vault/contracts/ai-vault-session-title'
import { withSpan } from '../../observability/tracer'
import type { ReadAiVaultFirstUserPromptArgs } from '../prompts/session-first-user-prompt-read'

import { sessionSearchServiceInit } from '../../ai-vault-search/session-search-service-init'
import { getSessionParseCachePersistenceOptions } from '../parse-cache/session-parse-cache-persistence'
import { buildAiVaultServiceEnv } from './session-scanner-service-env'
import { AiVaultScannerServiceClient } from './session-scanner-service-client'
import { AI_VAULT_SERVICE_ENTRY_FILENAME } from './session-scanner-service-entry-path'
import { getForkedChildEntryPathAsync } from '../../worker-threads/forked-child-entry-path'
import { lowerAiVaultServicePriority } from './session-scanner-service-priority'
import type {
  AiVaultServiceResultValue,
  AiVaultServiceScanOptions,
  AiVaultServiceSubagentRequest,
  AiVaultSessionSearchInit
} from './session-scanner-service-protocol'
import {
  requestLocalAiVaultScan,
  type LocalAiVaultScanProgressHandle
} from '../scan-lifecycle/ai-vault-local-scan-progress'

const AI_VAULT_SERVICE_HEAP_MB = 384
const AI_VAULT_SERVICE_HEAP_AFTER_OOM_MB = 1024

// A history that exhausted the default heap would exhaust it again on every Refresh.
function aiVaultServiceHeapMb(afterOutOfMemory: boolean): number {
  if (!afterOutOfMemory) {
    return AI_VAULT_SERVICE_HEAP_MB
  }
  // Small or containerized hosts give the scanner at most a quarter of their memory.
  const constrained = process.constrainedMemory()
  const memory = constrained > 0 ? Math.min(constrained, totalmem()) : totalmem()
  const quarterOfMemoryMb = Math.floor(memory / 4 / 1024 ** 2)
  return Math.max(
    AI_VAULT_SERVICE_HEAP_MB,
    Math.min(AI_VAULT_SERVICE_HEAP_AFTER_OOM_MB, quarterOfMemoryMb)
  )
}

let cachedAiVaultServiceEntry: { path: string; exists: boolean } | null = null

void (async () => {
  const resolved = await getForkedChildEntryPathAsync(AI_VAULT_SERVICE_ENTRY_FILENAME)
  const exists = await access(resolved).then(
    () => true,
    () => false
  )
  cachedAiVaultServiceEntry = { path: resolved, exists }
})()

export function spawnAiVaultServiceProcess(
  options: { afterOutOfMemory: boolean } = { afterOutOfMemory: false }
): ChildProcess {
  const fallbackDir = __dirname.replace(/([\\/])app\.asar(?=([\\/]|$))/, '$1app.asar.unpacked')
  const entryPath =
    cachedAiVaultServiceEntry?.path ?? join(fallbackDir, AI_VAULT_SERVICE_ENTRY_FILENAME)
  if (cachedAiVaultServiceEntry !== null && !cachedAiVaultServiceEntry.exists) {
    throw new Error(`AI Vault service entry not found: ${entryPath}`)
  }
  const child = fork(entryPath, [], {
    stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    execArgv: [`--max-old-space-size=${aiVaultServiceHeapMb(options.afterOutOfMemory)}`],
    env: buildAiVaultServiceEnv(),
    ...(process.platform === 'win32' ? { windowsHide: true } : {})
  })
  lowerAiVaultServicePriority(child.pid)
  child.unref()
  return child
}

let sharedClient: AiVaultScannerServiceClient | null = null
let idleTimeoutMs: number | undefined

/** Must run before the first request; the shared client reads it once. */
export function setAiVaultServiceIdleTimeoutMs(timeoutMs: number): void {
  idleTimeoutMs = timeoutMs
}

function getSharedClient(): AiVaultScannerServiceClient {
  sharedClient ??= new AiVaultScannerServiceClient({
    processFactory: spawnAiVaultServiceProcess,
    resolveSessionSearchRoots: localAiVaultScanRoots,
    init: () => ({
      sessionParseCache: getSessionParseCachePersistenceOptions(),
      sessionSearch: sessionSearchServiceInit()
    }),
    onStderr: (text) => console.error('[ai-vault-service]', text.trimEnd()),
    idleTimeoutMs
  })
  return sharedClient
}

export function scanAiVaultSessionsInService(
  options: AiVaultServiceScanOptions,
  signal?: AbortSignal,
  progress?: LocalAiVaultScanProgressHandle
): Promise<AiVaultListResult> {
  return withSpan('aiVault.scan.service', async (span) => {
    const value = await requestLocalAiVaultScan(
      (listener) =>
        getSharedClient().request<
          Extract<AiVaultServiceResultValue, { operation: 'scan' }>['value']
        >({ type: 'request', operation: 'scan', options }, signal, listener),
      { progress }
    )
    span.setAttribute('serviceDurationMs', value.durationMs)
    span.setAttribute('sessions', value.result.sessions.length)
    return value.result
  })
}

export function resolveAiVaultSessionTitlesInService(
  requests: AiVaultSessionTitleRequest[],
  signal?: AbortSignal
): Promise<AiVaultSessionTitlesResult> {
  return getSharedClient().request({ type: 'request', operation: 'titles', requests }, signal)
}

export function listAiVaultSubagentSessionsInService(
  request: AiVaultServiceSubagentRequest,
  signal?: AbortSignal
): Promise<AiVaultSubagentListResult> {
  return getSharedClient().request({ type: 'request', operation: 'subagents', request }, signal)
}

export function readAiVaultFirstUserPromptInService(
  request: ReadAiVaultFirstUserPromptArgs,
  signal?: AbortSignal
): Promise<ReadAiVaultFirstUserPromptResult> {
  return getSharedClient().request({ type: 'request', operation: 'firstPrompt', request }, signal)
}

export function searchSessionsInService(
  request: AiVaultSearchRequest,
  hostScope?: SessionSearchHostScope
): Promise<AiVaultSearchResponse> {
  return getSharedClient().request({
    type: 'request',
    operation: 'searchSessions',
    request,
    ...(hostScope ? { hostScope } : {})
  })
}

export function sessionSearchStatusInService(): Promise<AiVaultSearchStatus> {
  return getSharedClient().request({
    type: 'request',
    operation: 'searchStatus'
  })
}

export function reconcileSessionSearchInService(): Promise<void> {
  return getSharedClient().request({
    type: 'request',
    operation: 'searchReconcile'
  })
}

export function clearSessionSearchInService(): Promise<void> {
  return getSharedClient().request({
    type: 'request',
    operation: 'searchClear'
  })
}

export function updateSessionSearchInService(init: AiVaultSessionSearchInit): void {
  getSharedClient().updateSessionSearch(init)
}

export function invalidateAiVaultServiceCache(paths: string[]): Promise<void> {
  return sharedClient?.invalidate(paths) ?? Promise.resolve()
}

export function clearAiVaultServiceRestartCircuit(): void {
  sharedClient?.clearRestartCircuit()
}

export function resetAiVaultScannerServiceForTests(): void {
  sharedClient?.dispose()
  sharedClient = null
  idleTimeoutMs = undefined
}
