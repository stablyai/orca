import {
  localSessionSearchScanRoots,
  managedDevinCliDirectories
} from '../discovery/ai-vault-scan-roots'
import type { SessionSearchHostScope } from '../../ai-vault-search/session-search-service'
import { fork, spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { release, totalmem } from 'node:os'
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

import { sessionSearchServiceInit } from '../../ai-vault-search/session-search-service-init'
import { getSessionParseCachePersistenceOptions } from '../parse-cache/session-parse-cache-persistence'
import { buildAiVaultServiceEnv } from './session-scanner-service-env'
import { inheritedWorkerCompileCacheEnv } from '../../worker-threads/worker-compile-cache-env'
import { AiVaultScannerServiceClient } from './session-scanner-service-client'
import { getAiVaultServiceEntryPath } from './session-scanner-service-entry-path'
import {
  getNativeScanner,
  nativeScannerChildren,
  prepareNativeScanner,
  supportsNativeScannerRoots,
  watchNativeScannerStart
} from './session-scanner-service-native'
import { getAppEnvironment, hasAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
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

function nativeScannerOptedIn(): boolean {
  return process.env.ORCA_USE_RUST_SCANNER === '1' && hasAppEnvironment()
}

function prepareAiVaultServiceSpawn(): Promise<void> | null {
  if (!nativeScannerOptedIn()) {
    return null
  }
  const app = getAppEnvironment()
  return prepareNativeScanner({
    platform: process.platform,
    arch: process.arch,
    desktop: Boolean(process.versions.electron) && process.env.ELECTRON_RUN_AS_NODE !== '1',
    packaged: app.isPackaged(),
    appPath: app.getAppPath(),
    resourcesPath: process.resourcesPath,
    release: release(),
    argv: process.argv,
    env: process.env
  })
}

export function spawnAiVaultServiceProcess(
  options: { afterOutOfMemory: boolean } = { afterOutOfMemory: false }
): ChildProcess {
  const binary =
    nativeScannerOptedIn() &&
    supportsNativeScannerRoots({ devinAccountCliDirs: managedDevinCliDirectories() })
      ? getNativeScanner()
      : null
  if (binary) {
    const child = spawn(binary, [], {
      cwd: dirname(process.execPath),
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
      env: buildAiVaultServiceEnv()
    })
    nativeScannerChildren.add(child)
    watchNativeScannerStart(child)
    lowerAiVaultServicePriority(child.pid)
    child.unref()
    return child
  }
  const entryPath = getAiVaultServiceEntryPath()
  if (!existsSync(entryPath)) {
    throw new Error(`AI Vault service entry not found: ${entryPath}`)
  }
  const child = fork(entryPath, [], {
    cwd: dirname(process.execPath),
    stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    execArgv: aiVaultServiceExecArgv(options),
    env: { ...buildAiVaultServiceEnv(), ...inheritedWorkerCompileCacheEnv() },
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
    prepareSpawn: prepareAiVaultServiceSpawn,
    resolveSessionSearchRoots: localSessionSearchScanRoots,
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
