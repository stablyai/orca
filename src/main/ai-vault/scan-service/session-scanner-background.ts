import type {
  AiVaultListResult,
  AiVaultSubagentListResult,
  AiVaultFirstUserPromptResult as ReadAiVaultFirstUserPromptResult
} from '../../../shared/ai-vault/contracts/ai-vault-types'
import type {
  AiVaultSessionTitleRequest,
  AiVaultSessionTitlesResult
} from '../../../shared/ai-vault/contracts/ai-vault-session-title'
import type { ReadAiVaultFirstUserPromptArgs } from '../prompts/session-first-user-prompt-read'
import type {
  DeleteSessionsIfUnchangedRequest,
  DeleteSessionsIfUnchangedResult
} from '../deletion/session-delete-if-unchanged'

import {
  clearAiVaultServiceRestartCircuit,
  deleteAiVaultSessionsIfUnchangedInService,
  invalidateAiVaultServiceCache,
  listAiVaultSubagentSessionsInService,
  readAiVaultFirstUserPromptInService,
  resetAiVaultScannerServiceForTests,
  resolveAiVaultSessionTitlesInService,
  scanAiVaultSessionsInService
} from './session-scanner-service-spawn'
import type {
  AiVaultServiceScanOptions,
  AiVaultServiceSubagentRequest
} from './session-scanner-service-protocol'
import { isWslUncPath } from '../../../shared/file-access/wsl-paths'
import type { LocalAiVaultScanProgressHandle } from '../scan-lifecycle/ai-vault-local-scan-progress'

// Let forced refreshes retry after a local service circuit opens.
export function clearAiVaultBackgroundRestartCircuit(): void {
  clearAiVaultServiceRestartCircuit()
}

export function scanAiVaultSessionsInBackground(
  options: AiVaultServiceScanOptions,
  signal?: AbortSignal,
  progress?: LocalAiVaultScanProgressHandle
): Promise<AiVaultListResult> {
  return scanAiVaultSessionsInService(options, signal, progress)
}

export function resolveAiVaultSessionTitlesInBackground(
  requests: AiVaultSessionTitleRequest[],
  signal?: AbortSignal
): Promise<AiVaultSessionTitlesResult> {
  return resolveAiVaultSessionTitlesInService(requests, signal)
}

export function listAiVaultSubagentSessionsInBackground(
  request: AiVaultServiceSubagentRequest
): Promise<AiVaultSubagentListResult> {
  return listAiVaultSubagentSessionsInService(request)
}

export function readAiVaultFirstUserPromptInBackground(
  request: ReadAiVaultFirstUserPromptArgs
): Promise<ReadAiVaultFirstUserPromptResult> {
  if (process.platform === 'win32' && isWslUncPath(request.filePath)) {
    return import('../discovery/ai-vault-scan-roots').then(async ({ localAiVaultScanRoots }) => {
      const roots = await localAiVaultScanRoots()
      return readAiVaultFirstUserPromptInService({
        ...request,
        wslOpenCodeReaders: roots.wslOpenCodeReaders ?? []
      })
    })
  }
  return readAiVaultFirstUserPromptInService(request)
}

export async function deleteAiVaultSessionsIfUnchangedInBackground(
  request: DeleteSessionsIfUnchangedRequest,
  signal?: AbortSignal
): Promise<DeleteSessionsIfUnchangedResult> {
  const rootOptions =
    request.rootOptions ??
    (await import('../discovery/ai-vault-scan-roots').then(({ localAiVaultScanRoots }) =>
      localAiVaultScanRoots().then(
        ({ antigravityChatBrainDir, devinAccountCliDirs, opencodeAccountDataDirs }) => ({
          antigravityChatBrainDir,
          devinAccountCliDirs,
          opencodeAccountDataDirs
        })
      )
    ))
  return deleteAiVaultSessionsIfUnchangedInService({ ...request, rootOptions }, signal)
}

export function invalidateAiVaultBackgroundCache(paths: string[]): Promise<void> {
  return invalidateAiVaultServiceCache(paths)
}

export function resetAiVaultScannerBackgroundForTests(): void {
  resetAiVaultScannerServiceForTests()
}
