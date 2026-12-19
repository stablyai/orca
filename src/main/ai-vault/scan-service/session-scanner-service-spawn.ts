import { localSessionSearchScanRoots } from '../discovery/ai-vault-scan-roots'
import type { SessionSearchHostScope } from '../../ai-vault-search/session-search-service'
import { fork, spawn, type ChildProcess } from 'node:child_process'
import { isBunAotExecutable } from '../../../shared/runtime/bun-compiled-executable'
import {
  desktopAppResourcesPathEnv,
  resolveDesktopBunAotRuntimePath
} from '../../../shared/runtime/desktop-bun-aot-runtime'
import { buildOrcaInternalChildArgs } from '../../../shared/runtime/orcad-internal-child'
import { startBunAotHelperHealthProbe } from '../../runtime/bun-aot-runtime-health'
import { existsSync } from 'node:fs'
import { totalmem } from 'node:os'
import { dirname } from 'node:path'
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
import type { OpenCodeWslRuntime } from '../scanners/opencode/reader-transport/session-scanner-opencode-wsl-runtime'

import { sessionSearchServiceInit } from '../../ai-vault-search/session-search-service-init'
import { getSessionParseCachePersistenceOptions } from '../parse-cache/session-parse-cache-options'
import { buildAiVaultServiceEnv } from './session-scanner-service-env'
import { inheritedWorkerCompileCacheEnv } from '../../worker-threads/worker-compile-cache-env'
import { AiVaultScannerServiceClient } from './session-scanner-service-client'
import { getAiVaultServiceEntryPath } from './session-scanner-service-entry-path'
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

const AI_VAULT_SERVICE_HEAP_MB = 256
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

export function aiVaultServiceExecArgv(options: {
  afterOutOfMemory: boolean
  isBun?: boolean
}): string[] {
  if (options.isBun ?? 'bun' in process.versions) {
    // Bun/JSC rejects V8 heap flags; use --smol for low-memory GC targets unless retrying after OOM.
    return options.afterOutOfMemory ? [] : ['--smol']
  }
  return [
    '--max-semi-space-size=4',
    `--max-old-space-size=${aiVaultServiceHeapMb(options.afterOutOfMemory)}`
  ]
}

export function spawnAiVaultServiceProcess(
  options: { afterOutOfMemory: boolean } = { afterOutOfMemory: false }
): ChildProcess {
  const internalRuntimeExec = isBunAotExecutable()
    ? process.execPath
    : resolveDesktopBunAotRuntimePath()
  const healthProbe = startBunAotHelperHealthProbe('scanner', internalRuntimeExec !== null)
  const child = internalRuntimeExec
    ? spawn(internalRuntimeExec, buildOrcaInternalChildArgs('session-scanner-service-entry'), {
        cwd: dirname(internalRuntimeExec),
        stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
        env: {
          ...buildAiVaultServiceEnv(),
          ...inheritedWorkerCompileCacheEnv(),
          ...desktopAppResourcesPathEnv(),
          ...(options.afterOutOfMemory ? {} : { BUN_OPTIONS: '--smol' })
        },
        ...(process.platform === 'win32' ? { windowsHide: true } : {})
      })
    : (() => {
        const entryPath = getAiVaultServiceEntryPath()
        if (!existsSync(entryPath)) {
          throw new Error(`AI Vault service entry not found: ${entryPath}`)
        }
        return fork(entryPath, [], {
          cwd: dirname(process.execPath),
          stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
          execArgv: aiVaultServiceExecArgv(options),
          env: { ...buildAiVaultServiceEnv(), ...inheritedWorkerCompileCacheEnv() },
          ...(process.platform === 'win32' ? { windowsHide: true } : {})
        })
      })()
  const onScannerReadyMessage = (message: unknown): void => {
    if (
      typeof message === 'object' &&
      message !== null &&
      'type' in message &&
      message.type === 'ready'
    ) {
      child.off('message', onScannerReadyMessage)
      healthProbe.markReady(child.pid)
    }
  }
  child.on('message', onScannerReadyMessage)
  child.once('exit', () => child.off('message', onScannerReadyMessage))
  lowerAiVaultServicePriority(child.pid)
  child.unref()
  return child
}

const clients: Partial<Record<'history' | 'sidebar', AiVaultScannerServiceClient>> = {}
let idleTimeoutMs: number | undefined

/** Must run before the first request; the shared client reads it once. */
export function setAiVaultServiceIdleTimeoutMs(timeoutMs: number): void {
  idleTimeoutMs = timeoutMs
}

// The cancellation watchdog retires an entire child. Keep disposable sidebar reads
// off the History worker and never open another writer for its cache or search index.
function getSharedClient(transient = false): AiVaultScannerServiceClient {
  const role = transient ? 'sidebar' : 'history'
  clients[role] ??= new AiVaultScannerServiceClient({
    processFactory: spawnAiVaultServiceProcess,
    // Isolate cancellation and cache writers without granting a second queue budget.
    transient,
    peer: () => clients[transient ? 'history' : 'sidebar'],
    resolveSessionSearchRoots: transient ? undefined : localSessionSearchScanRoots,
    init: () => ({
      sessionParseCache: transient ? null : getSessionParseCachePersistenceOptions(),
      sessionSearch: transient ? null : sessionSearchServiceInit()
    }),
    onStderr: (text) =>
      console.error(transient ? '[ai-vault-sidebar]' : '[ai-vault-service]', text.trimEnd()),
    idleTimeoutMs: transient ? Math.min(idleTimeoutMs ?? 30_000, 30_000) : idleTimeoutMs
  })
  return clients[role]
}

export function scanAiVaultSessionsInService(
  options: AiVaultServiceScanOptions,
  signal?: AbortSignal,
  progress?: LocalAiVaultScanProgressHandle,
  transient = false
): Promise<AiVaultListResult> {
  return withSpan('aiVault.scan.service', async (span) => {
    const value = await requestLocalAiVaultScan(
      (listener) =>
        getSharedClient(transient).request<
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
  signal?: AbortSignal,
  wslOpenCodeReaders?: readonly OpenCodeWslRuntime[]
): Promise<AiVaultSessionTitlesResult> {
  return getSharedClient().request(
    {
      type: 'request',
      operation: 'titles',
      requests,
      ...(wslOpenCodeReaders ? { wslOpenCodeReaders } : {})
    },
    signal
  )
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
  // Order invalidation before the next sidebar read, but only History owns the deletion barrier.
  void clients.sidebar?.invalidate(paths).catch((error: unknown) => {
    console.warn('[ai-vault-sidebar] cache invalidation failed:', error)
  })
  return clients.history?.invalidate(paths) ?? Promise.resolve()
}

export function clearAiVaultServiceRestartCircuit(transient = false): void {
  clients[transient ? 'sidebar' : 'history']?.clearRestartCircuit()
}

export function resetAiVaultScannerServiceForTests(): void {
  clients.history?.dispose()
  delete clients.history
  clients.sidebar?.dispose()
  delete clients.sidebar
  idleTimeoutMs = undefined
}
