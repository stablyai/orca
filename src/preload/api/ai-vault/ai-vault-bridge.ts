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
import { isPlainRecord } from '../../../shared/validation/plain-record'
import { HOSTS_BEFORE, isMethodMissing } from '#shared/older-versions/hosts-before'

function isUnknownSessionSearchMethod(error: unknown): boolean {
  if (!error || typeof error !== 'object' || !('code' in error)) {
    return false
  }
  return error.code === -32601 || isMethodMissing(error, HOSTS_BEFORE.v1_4_204)
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0
}

function isValidSearchHit(value: unknown): boolean {
  return (
    isPlainRecord(value) && isPlainRecord(value.source) && typeof value.source.presence === 'string'
  )
}

const UNAVAILABLE_REASONS = new Set([
  'disabled',
  'not-ready',
  'no-service',
  'scope-unknown',
  'unsupported-agent'
])

export function parseAiVaultSearchIpcResponse(
  raw: unknown,
  includeDebug: boolean
): AiVaultSearchResponse {
  if (!isPlainRecord(raw) || typeof raw.kind !== 'string') {
    throw new Error('Invalid session search response.')
  }
  if (raw.kind === 'unavailable') {
    if (typeof raw.reason !== 'string' || !UNAVAILABLE_REASONS.has(raw.reason)) {
      throw new Error('Invalid session search response.')
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Main validated AiVaultSearchResponseSchema and preload verified kind === 'unavailable' and reason.
    return { kind: 'unavailable', reason: raw.reason } as AiVaultSearchResponse
  }
  if (raw.kind === 'malformed-cursor') {
    return { kind: 'malformed-cursor' }
  }
  if (raw.kind === 'stale-cursor') {
    if (
      !isNonNegativeInt(raw.generation) ||
      (raw.expectedGeneration !== undefined && !isNonNegativeInt(raw.expectedGeneration))
    ) {
      throw new Error('Invalid session search response.')
    }
    return {
      kind: 'stale-cursor',
      generation: raw.generation,
      ...(Object.hasOwn(raw, 'expectedGeneration')
        ? { expectedGeneration: raw.expectedGeneration }
        : {})
    }
  }
  if (raw.kind !== 'results' || !Array.isArray(raw.hits) || !raw.hits.every(isValidSearchHit)) {
    throw new Error('Invalid session search response.')
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Main validated AiVaultSearchResponseSchema and preload verified kind === 'results' and hits shape.
  const result = raw as Extract<AiVaultSearchResponse, { kind: 'results' }>
  const { debug, ...fields } = result
  return {
    ...fields,
    hits: result.hits.map((hit) => redactForTransport(hit, 'ipc')),
    ...(includeDebug && debug ? { debug } : {})
  }
}

// Main validates AiVaultSearchRequestSchema/ResponseSchema/StatusSchema on this same-build IPC boundary.
async function searchSessionsViaIpc(
  request: AiVaultSearchRequest,
  executionHostScope?: ExecutionHostScope
): Promise<AiVaultSearchResponse> {
  let raw: unknown
  try {
    raw = await ipcRenderer.invoke(
      'aiVault:searchSessions',
      {
        ...request,
        supportedAgents: [...AI_VAULT_AGENTS],
        supportsQoderHistory: true,
        supportsJcodeHistory: true
      },
      executionHostScope
    )
  } catch (error) {
    if (isUnknownSessionSearchMethod(error)) {
      return { kind: 'unavailable', reason: 'no-service' }
    }
    throw error
  }
  return parseAiVaultSearchIpcResponse(raw, Boolean(request.debug))
}

async function searchStatusViaIpc(
  executionHostScope?: ExecutionHostId
): Promise<AiVaultSearchStatus> {
  try {
    const raw: unknown = await ipcRenderer.invoke('aiVault:searchStatus', executionHostScope)
    if (
      !isPlainRecord(raw) ||
      typeof raw.enabled !== 'boolean' ||
      !Array.isArray(raw.degradedRoots)
    ) {
      throw new Error('Invalid session search status.')
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Main validated AiVaultSearchStatusSchema and preload verified required status fields.
    return raw as AiVaultSearchStatus
  } catch (error) {
    if (isUnknownSessionSearchMethod(error)) {
      return unavailableSessionSearchStatus()
    }
    throw error
  }
}

export const aiVaultApi = {
  createConversationReference: (request) =>
    ipcRenderer.invoke('aiVault:createConversationReference', request),
  readConversationReference: (request) =>
    ipcRenderer.invoke('aiVault:readConversationReference', request),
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
