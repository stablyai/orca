import type {
  AiMemoryBootstrapSnapshot,
  AiMemoryExportRequest,
  AiMemoryExportResult,
  AiMemoryImportRequest,
  AiMemoryImportResult,
  AiMemoryMaintenanceAction,
  AiMemoryMaintenanceResult,
  AiMemoryPageDetail,
  AiMemoryPageSummary,
  AiMemoryProviderConfig,
  AiMemoryProviderId,
  AiMemoryRemoteProject,
  AiMemorySearchResult,
  AiMemorySetupAction,
  AiMemorySetupResult,
  AiMemoryStatus,
  AiMemoryWritePageInput
} from '../../../../shared/ai-memory/ai-memory-types'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { AiMemoryPickPathOptions } from '../../../../preload/api/ai-memory/ai-memory-api'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { callRuntimeRpc } from '../rpc/calls/runtime-rpc-call'

const LONG_OPERATION_TIMEOUT_MS = 130_000
const SETUP_OPERATION_TIMEOUT_MS = 310_000

export const LOCAL_AI_MEMORY_TARGET: RuntimeClientTarget = { kind: 'local' }

let pendingAiMemoryHostTarget: RuntimeClientTarget | null = null

export function setPendingAiMemoryHostTarget(target: RuntimeClientTarget | null): void {
  pendingAiMemoryHostTarget = target
}

export function consumePendingAiMemoryHostTarget(): RuntimeClientTarget | null {
  const next = pendingAiMemoryHostTarget
  pendingAiMemoryHostTarget = null
  return next
}

export function isAiMemoryUnsupportedOnHostError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === 'method_not_found'
  )
}

function call<T>(
  target: RuntimeClientTarget,
  method: string,
  params: unknown = {},
  timeoutMs?: number
): Promise<T> {
  return callRuntimeRpc<T>(
    target,
    `aiMemory.${method}`,
    params,
    timeoutMs ? { timeoutMs } : undefined
  )
}

export function getAiMemoryBootstrapSnapshot(
  target: RuntimeClientTarget
): Promise<AiMemoryBootstrapSnapshot> {
  return call<AiMemoryBootstrapSnapshot>(target, 'getBootstrapSnapshot')
}

export function updateAiMemoryConfig(
  target: RuntimeClientTarget,
  patch: {
    activeProviderId?: AiMemoryProviderId
    providerId?: AiMemoryProviderId
    providerConfig?: Partial<AiMemoryProviderConfig>
  }
): Promise<AiMemoryBootstrapSnapshot> {
  return call<AiMemoryBootstrapSnapshot>(target, 'updateConfig', patch)
}

export function getAiMemoryStatus(
  target: RuntimeClientTarget,
  providerConfig?: Partial<AiMemoryProviderConfig>
): Promise<AiMemoryStatus> {
  return call<AiMemoryStatus>(target, 'getStatus', providerConfig ? { providerConfig } : {})
}

export function listAiMemoryProjects(
  target: RuntimeClientTarget
): Promise<AiMemoryRemoteProject[]> {
  return call<AiMemoryRemoteProject[]>(target, 'listProjects')
}

export function createAiMemoryProject(
  target: RuntimeClientTarget,
  input: { workspace: string; project: string; repoPath?: string }
): Promise<AiMemoryRemoteProject> {
  return call<AiMemoryRemoteProject>(target, 'createProject', input)
}

export function linkAiMemoryRepo(
  target: RuntimeClientTarget,
  input: {
    repoId: string
    repoPath: string
    repoName: string
    workspace: string
    project: string
    writeMarkerFile?: boolean
  }
): Promise<AiMemoryBootstrapSnapshot> {
  return call<AiMemoryBootstrapSnapshot>(target, 'linkRepo', input)
}

export function unlinkAiMemoryRepo(
  target: RuntimeClientTarget,
  input: { repoId: string; repoPath: string; removeMarkerFile?: boolean }
): Promise<AiMemoryBootstrapSnapshot> {
  return call<AiMemoryBootstrapSnapshot>(target, 'unlinkRepo', input)
}

export function listAiMemoryPages(
  target: RuntimeClientTarget,
  input: { workspace: string; project: string }
): Promise<AiMemoryPageSummary[]> {
  return call<AiMemoryPageSummary[]>(target, 'listPages', input)
}

export function readAiMemoryPage(
  target: RuntimeClientTarget,
  input: { workspace: string; project: string; path: string }
): Promise<AiMemoryPageDetail> {
  return call<AiMemoryPageDetail>(target, 'readPage', input)
}

export function writeAiMemoryPage(
  target: RuntimeClientTarget,
  input: AiMemoryWritePageInput
): Promise<AiMemoryPageDetail> {
  return call<AiMemoryPageDetail>(target, 'writePage', input)
}

export function deleteAiMemoryPage(
  target: RuntimeClientTarget,
  input: { workspace: string; project: string; path: string }
): Promise<void> {
  return call<void>(target, 'deletePage', input)
}

export function searchAiMemory(
  target: RuntimeClientTarget,
  input: { workspace: string; project: string; query: string; limit?: number }
): Promise<AiMemorySearchResult[]> {
  return call<AiMemorySearchResult[]>(target, 'search', input)
}

export function exportAiMemory(
  target: RuntimeClientTarget,
  input: AiMemoryExportRequest
): Promise<AiMemoryExportResult> {
  return call<AiMemoryExportResult>(target, 'exportMemory', input, LONG_OPERATION_TIMEOUT_MS)
}

export function importAiMemory(
  target: RuntimeClientTarget,
  input: AiMemoryImportRequest
): Promise<AiMemoryImportResult> {
  return call<AiMemoryImportResult>(target, 'importMemory', input, LONG_OPERATION_TIMEOUT_MS)
}

export function runAiMemoryMaintenance(
  target: RuntimeClientTarget,
  input: { workspace: string; project: string; action: AiMemoryMaintenanceAction }
): Promise<AiMemoryMaintenanceResult> {
  return call<AiMemoryMaintenanceResult>(target, 'runMaintenance', input, LONG_OPERATION_TIMEOUT_MS)
}

export function runAiMemorySetup(
  target: RuntimeClientTarget,
  action: AiMemorySetupAction
): Promise<AiMemorySetupResult> {
  return call<AiMemorySetupResult>(target, 'runSetup', { action }, SETUP_OPERATION_TIMEOUT_MS)
}

export function canPickAiMemoryPath(target: RuntimeClientTarget): boolean {
  return !isWebClientLocation() && target.kind === 'local'
}

export function pickAiMemoryLocalPath(options: AiMemoryPickPathOptions): Promise<string | null> {
  return window.api.aiMemory.pickPath(options)
}
