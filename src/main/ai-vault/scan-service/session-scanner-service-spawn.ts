import type { AiVaultServiceClientOptions } from './session-scanner-service-client-state'
import type { ConversationTranscriptRead } from '../conversation-transcript-reader'
import type { ConversationReferencePage } from '#shared/conversation-reference'
import { localSessionSearchScanRoots } from '../discovery/ai-vault-scan-roots'
import type { SessionSearchHostScope } from '../../ai-vault-search/session-search-service'
import { fork, spawn, type ChildProcess } from 'node:child_process'
import { isBunAotExecutable } from '../../../shared/runtime/bun-compiled-executable'
import {
  desktopAppResourcesPathEnv,
  resolveReadyDesktopBunAotRuntimePath
} from '../../../shared/runtime/desktop-bun-aot-runtime'
import { buildOrcaInternalChildArgs } from '../../../shared/runtime/orcad-internal-child'
import { isScannerHeldOnNode } from '../../bun-runtime/bun-aot-scanner-slow-start'
import { registerBunAotHelperProbe } from '../../bun-runtime/bun-aot-helper-session-health'
import {
  recordBunAotStartupFailure,
  registerBunAotStartupChild,
  startBunAotHelperHealthProbe
} from '../../bun-runtime/bun-aot-runtime-health'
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
import { isAiVaultServiceChildMessage } from './session-scanner-service-protocol'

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

function resolveAiVaultServiceBunRuntimePath(): string | null {
  if (isBunAotExecutable()) {
    return process.execPath
  }
  return isScannerHeldOnNode() ? null : resolveReadyDesktopBunAotRuntimePath()
}

/** Windows shows its app-starting cursor whenever fork() launches the GUI Electron executable. */
export function canWakeAiVaultServiceInBackground(): boolean {
  return (
    process.platform !== 'win32' ||
    process.versions.electron === undefined ||
    resolveAiVaultServiceBunRuntimePath() !== null
  )
}

export function spawnAiVaultServiceProcess(
  options: { afterOutOfMemory: boolean } = { afterOutOfMemory: false }
): ChildProcess {
  const internalRuntimeExec = resolveAiVaultServiceBunRuntimePath()
  const usesDesktopBunAot = !isBunAotExecutable() && internalRuntimeExec !== null
  const healthProbe = startBunAotHelperHealthProbe('scanner', internalRuntimeExec !== null)
  const child = internalRuntimeExec
    ? (() => {
        try {
          return spawn(
            internalRuntimeExec,
            buildOrcaInternalChildArgs('session-scanner-service-entry'),
            {
              cwd: dirname(internalRuntimeExec),
              stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
              env: {
                ...buildAiVaultServiceEnv(),
                ...inheritedWorkerCompileCacheEnv(),
                ...desktopAppResourcesPathEnv(),
                ...(options.afterOutOfMemory ? {} : { BUN_OPTIONS: '--smol' })
              },
              ...(process.platform === 'win32' ? { windowsHide: true } : {})
            }
          )
        } catch (error) {
          if (usesDesktopBunAot) {
            const code =
              error instanceof Error && 'code' in error && typeof error.code === 'string'
                ? error.code
                : null
            recordBunAotStartupFailure('scanner', code ? `spawn_error_${code}` : 'spawn_error')
          }
          throw error
        }
      })()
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
  registerBunAotHelperProbe(child, healthProbe)
  if (!isBunAotExecutable()) {
    registerBunAotStartupChild(child, 'scanner', usesDesktopBunAot ? 'bun_aot' : 'electron_node')
  }
  // Windows strictly preempts BELOW_NORMAL init under CPU load; POSIX lowers at spawn so worker threads inherit nice.
  const deferPriorityLoweringUntilReady = process.platform === 'win32'
  const onScannerReadyMessage = (message: unknown): void => {
    if (isAiVaultServiceChildMessage(message) && message.type === 'ready') {
      child.off('message', onScannerReadyMessage)
      if (deferPriorityLoweringUntilReady) {
        lowerAiVaultServicePriority(child.pid)
      }
      healthProbe.markReady(message.pid, () => child.exitCode === null && child.signalCode === null)
    }
  }
  child.on('message', onScannerReadyMessage)
  child.once('exit', () => child.off('message', onScannerReadyMessage))
  if (!deferPriorityLoweringUntilReady) {
    lowerAiVaultServicePriority(child.pid)
  }
  child.unref()
  return child
}

let sharedClient: AiVaultScannerServiceClient | null = null
let referenceClient: AiVaultScannerServiceClient | null = null
let idleTimeoutMs: number | undefined

/** Must run before the first request; the shared client reads it once. */
export function setAiVaultServiceIdleTimeoutMs(timeoutMs: number): void {
  idleTimeoutMs = timeoutMs
}

const scannerProcess = {
  processFactory: spawnAiVaultServiceProcess,
  onStderr: (text: string) => console.error('[ai-vault-service]', text.trimEnd())
}

const scannerOptions: AiVaultServiceClientOptions = {
  ...scannerProcess,
  canWakeInBackground: canWakeAiVaultServiceInBackground,
  resolveSessionSearchRoots: localSessionSearchScanRoots,
  init: () => ({
    sessionParseCache: getSessionParseCachePersistenceOptions(),
    sessionSearch: sessionSearchServiceInit()
  })
}

function getSharedClient(): AiVaultScannerServiceClient {
  sharedClient ??= new AiVaultScannerServiceClient({ ...scannerOptions, idleTimeoutMs })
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

export function readConversationTranscriptInService(
  request: ConversationTranscriptRead,
  signal?: AbortSignal
): Promise<Omit<ConversationReferencePage, 'reference'>> {
  // Retiring a slow reference reader must never interrupt scans or flush an old parse cache.
  referenceClient ??= new AiVaultScannerServiceClient({
    ...scannerProcess,
    init: () => ({ sessionParseCache: null, sessionSearch: null }),
    idleTimeoutMs
  })
  return referenceClient.request(
    { type: 'request', operation: 'conversationRead', request },
    signal
  )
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
  referenceClient?.clearRestartCircuit()
}

export function resetAiVaultScannerServiceForTests(): void {
  referenceClient?.dispose()
  referenceClient = null
  sharedClient?.dispose()
  sharedClient = null
  idleTimeoutMs = undefined
}
