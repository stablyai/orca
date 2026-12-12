import { AI_VAULT_AGENTS } from '../../../shared/ai-vault/contracts/ai-vault-types'
import { redactForTransport } from '../../../shared/ai-vault/search/ai-vault-search-transport'
import type {
  AiVaultSearchRequest,
  AiVaultSearchResponse,
  AiVaultSearchStatus
} from '../../../shared/ai-vault/search/ai-vault-search-types'
import type {
  ExecutionHostId,
  ExecutionHostScope
} from '../../../shared/execution-host/execution-host'
import { ipcRenderer } from 'electron'
import type {
  AiVaultDeleteSessionArgs,
  AiVaultDeleteSessionResult
} from '../../../shared/ai-vault/contracts/ai-vault-session-deletion'
import type {
  AiVaultFirstUserPromptArgs,
  AiVaultListArgs,
  AiVaultSubagentListArgs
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

export const aiVaultApi = {
  // Main validates, negotiates, and redacts every remote leg before answering this same-build IPC boundary.
  searchSessions: async (
    request: AiVaultSearchRequest,
    executionHostScope?: ExecutionHostScope
  ): Promise<AiVaultSearchResponse> => {
    const result: AiVaultSearchResponse = await ipcRenderer.invoke(
      'aiVault:searchSessions',
      {
        ...request,
        supportedAgents: [...AI_VAULT_AGENTS],
        supportsQoderHistory: true,
        supportsJcodeHistory: true
      },
      executionHostScope
    )
    if (result.kind !== 'results') {
      return result
    }
    const { debug, ...fields } = result
    return {
      ...fields,
      hits: result.hits.map((hit) => redactForTransport(hit, 'ipc')),
      ...(request.debug && debug ? { debug } : {})
    }
  },
  searchStatus: (executionHostScope?: ExecutionHostId): Promise<AiVaultSearchStatus> =>
    ipcRenderer.invoke('aiVault:searchStatus', executionHostScope),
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
    ipcRenderer.on('aiVault:windowFocused', listener)
    return () => ipcRenderer.removeListener('aiVault:windowFocused', listener)
  },
  getScanProgress: (scanKey: string): Promise<AiVaultScanProgress | null> =>
    ipcRenderer.invoke('aiVault:getScanProgress', scanKey),
  onScanProgress: (callback: (update: AiVaultScanProgressUpdate) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, update: AiVaultScanProgressUpdate) =>
      callback(update)
    ipcRenderer.on(AI_VAULT_SCAN_PROGRESS_CHANNEL, listener)
    return () => ipcRenderer.removeListener(AI_VAULT_SCAN_PROGRESS_CHANNEL, listener)
  },
  onScanPartialSessions: (
    callback: (update: AiVaultScanPartialSessionsUpdate) => void
  ): (() => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      update: AiVaultScanPartialSessionsUpdate
    ) => callback(update)
    ipcRenderer.on(AI_VAULT_SCAN_PARTIAL_SESSIONS_CHANNEL, listener)
    return () => ipcRenderer.removeListener(AI_VAULT_SCAN_PARTIAL_SESSIONS_CHANNEL, listener)
  }
} satisfies PreloadApi['aiVault']
