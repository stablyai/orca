import type {
  AiVaultSearchRequest,
  AiVaultSearchResponse,
  AiVaultSearchStatus
} from '../../../shared/ai-vault/search/ai-vault-search-types'
import { redactForTransport } from '../../../shared/ai-vault/search/ai-vault-search-transport'
import { unavailableSessionSearchStatus } from '../../../shared/ai-vault/search/ai-vault-search-unavailable-status'
import type {
  ExecutionHostId,
  ExecutionHostScope
} from '../../../shared/execution-host/execution-host'
import { ipcRenderer } from 'electron'
import { subscribeToIpc } from '../subscribe-to-ipc'
import type {
  AiVaultDeleteSessionArgs,
  AiVaultDeleteSessionResult
} from '../../../shared/ai-vault/contracts/ai-vault-session-deletion'
import {
  AI_VAULT_AGENTS,
  type AiVaultFirstUserPromptArgs,
  type AiVaultListArgs,
  type AiVaultSubagentListArgs
} from '../../../shared/ai-vault/contracts/ai-vault-types'
import type { AiVaultSessionTitlesArgs } from '../../../shared/ai-vault/contracts/ai-vault-session-title'
import type { AiVaultPrepareSessionResumeRequest } from '../../../shared/ai-vault/resume/ai-vault-resume-preparation'
import type { AiVaultSessionHandoffArgs } from '../../../shared/ai-vault/contracts/ai-vault-session-handoff'
import type { PreloadApi } from '../../api-types'
import {
  AI_VAULT_SCAN_PARTIAL_SESSIONS_CHANNEL,
  AI_VAULT_SCAN_PROGRESS_CHANNEL,
  type AiVaultScanPartialSessionsUpdate,
  type AiVaultScanProgress,
  type AiVaultScanProgressUpdate
} from '../../../shared/ai-vault/scanning/ai-vault-scan-progress'

function isUnknownSessionSearchMethod(error: unknown): boolean {
  if (!error || typeof error !== 'object' || !('code' in error)) {
    return false
  }
  return error.code === -32601 || error.code === 'method_not_found'
}

// Main validates AiVaultSearchRequestSchema and negotiates/redacts every remote leg on this same-build IPC boundary.
async function searchSessionsViaIpc(
  request: AiVaultSearchRequest,
  executionHostScope?: ExecutionHostScope
): Promise<AiVaultSearchResponse> {
  let result: AiVaultSearchResponse
  try {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Same-build main IPC validates the request and returns a typed AiVaultSearchResponse.
    result = (await ipcRenderer.invoke(
      'aiVault:searchSessions',
      {
        ...request,
        supportedAgents: [...AI_VAULT_AGENTS],
        supportsQoderHistory: true,
        supportsJcodeHistory: true
      },
      executionHostScope
    )) as AiVaultSearchResponse
  } catch (error) {
    if (isUnknownSessionSearchMethod(error)) {
      return { kind: 'unavailable', reason: 'no-service' }
    }
    throw error
  }
  if (result.kind !== 'results') {
    return result
  }
  const { debug, ...fields } = result
  return {
    ...fields,
    hits: result.hits.map((hit) => redactForTransport(hit, 'ipc')),
    ...(request.debug && debug ? { debug } : {})
  }
}

async function searchStatusViaIpc(
  executionHostScope?: ExecutionHostId
): Promise<AiVaultSearchStatus> {
  try {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Same-build main IPC returns a typed AiVaultSearchStatus.
    return (await ipcRenderer.invoke(
      'aiVault:searchStatus',
      executionHostScope
    )) as AiVaultSearchStatus
  } catch (error) {
    if (isUnknownSessionSearchMethod(error)) {
      return unavailableSessionSearchStatus()
    }
    throw error
  }
}

export const aiVaultApi = {
  searchSessions: (request: AiVaultSearchRequest, executionHostScope?: ExecutionHostScope) =>
    searchSessionsViaIpc(request, executionHostScope),
  searchStatus: (executionHostScope?: ExecutionHostId) => searchStatusViaIpc(executionHostScope),
  setSearchEnabled: (
    executionHostId: ExecutionHostId,
    enabled: boolean
  ): Promise<AiVaultSearchStatus> =>
    ipcRenderer.invoke('aiVault:setSearchEnabled', executionHostId, enabled),
  clearSearchIndex: (): Promise<void> => ipcRenderer.invoke('aiVault:clearSearchIndex'),
  listSessions: (args?: AiVaultListArgs) => ipcRenderer.invoke('aiVault:listSessions', args),
  resolveSessionTitles: (args: AiVaultSessionTitlesArgs) =>
    ipcRenderer.invoke('aiVault:resolveSessionTitles', args),
  cancelListSessions: (args: { requestToken: string }): Promise<void> =>
    ipcRenderer.invoke('aiVault:cancelListSessions', args),
  prepareSessionResume: (args: AiVaultPrepareSessionResumeRequest) =>
    ipcRenderer.invoke('aiVault:prepareSessionResume', args),
  prepareSessionHandoff: (args: AiVaultSessionHandoffArgs) =>
    ipcRenderer.invoke('aiVault:prepareSessionHandoff', args),
  listSubagentSessions: (args: AiVaultSubagentListArgs) =>
    ipcRenderer.invoke('aiVault:listSubagentSessions', args),
  getFirstUserPrompt: (args: AiVaultFirstUserPromptArgs) =>
    ipcRenderer.invoke('aiVault:getFirstUserPrompt', args),
  deleteSession: (args: AiVaultDeleteSessionArgs): Promise<AiVaultDeleteSessionResult> =>
    ipcRenderer.invoke('aiVault:deleteSession', args),
  onWindowFocused: (callback: () => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent) => callback()
    return subscribeToIpc('aiVault:windowFocused', listener)
  },
  getScanProgress: (scanKey: string): Promise<AiVaultScanProgress | null> =>
    ipcRenderer.invoke('aiVault:getScanProgress', scanKey),
  onScanProgress: (callback: (update: AiVaultScanProgressUpdate) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, update: AiVaultScanProgressUpdate) =>
      callback(update)
    return subscribeToIpc(AI_VAULT_SCAN_PROGRESS_CHANNEL, listener)
  },
  onScanPartialSessions: (
    callback: (update: AiVaultScanPartialSessionsUpdate) => void
  ): (() => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      update: AiVaultScanPartialSessionsUpdate
    ) => callback(update)
    return subscribeToIpc(AI_VAULT_SCAN_PARTIAL_SESSIONS_CHANNEL, listener)
  }
} satisfies PreloadApi['aiVault']
