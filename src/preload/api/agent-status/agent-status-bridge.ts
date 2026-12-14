import { ipcRenderer } from 'electron'
import type {
  AgentStatusClearIpcPayload,
  AgentStatusIpcPayload,
  MigrationUnsupportedPtyEntry
} from '../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { AgentInterruptInferenceRequest } from '../../../shared/agent-status/lifecycle/agent-interrupt-intent'
import type { AgentQuestionAnsweredInferenceRequest } from '../../../shared/agent-status/lifecycle/agent-question-answered-intent'
import type { AgentListVerdictUpdate } from '../../../shared/agent-status/presentation/agent-list-status'
import type { PreloadApi } from '../../api-types'

export const agentStatusApi = {
  onSet: (callback: (data: AgentStatusIpcPayload) => void): (() => void) => {
    const singleListener = (_event: Electron.IpcRendererEvent, data: AgentStatusIpcPayload) =>
      callback(data)
    const batchListener = (_event: Electron.IpcRendererEvent, batch: AgentStatusIpcPayload[]) => {
      if (!Array.isArray(batch)) {
        return
      }
      for (const item of batch) {
        callback(item)
      }
    }
    ipcRenderer.on('agentStatus:set', singleListener)
    ipcRenderer.on('agentStatus:setBatch', batchListener)
    return () => {
      ipcRenderer.removeListener('agentStatus:set', singleListener)
      ipcRenderer.removeListener('agentStatus:setBatch', batchListener)
    }
  },
  onClear: (callback: (data: AgentStatusClearIpcPayload) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, data: AgentStatusClearIpcPayload) =>
      callback(data)
    ipcRenderer.on('agentStatus:clear', listener)
    return () => ipcRenderer.removeListener('agentStatus:clear', listener)
  },
  getSnapshot: (): Promise<AgentStatusIpcPayload[]> =>
    ipcRenderer.invoke('agentStatus:getSnapshot'),
  inferInterrupt: (request: AgentInterruptInferenceRequest): Promise<boolean> =>
    ipcRenderer.invoke('agentStatus:inferInterrupt', request),
  hasVerifiableAgentProcess: (paneKey: string): Promise<boolean> =>
    ipcRenderer.invoke('agentStatus:hasVerifiableAgentProcess', paneKey),
  inferQuestionAnswered: (request: AgentQuestionAnsweredInferenceRequest): Promise<boolean> =>
    ipcRenderer.invoke('agentStatus:inferQuestionAnswered', request),
  onMigrationUnsupported: (
    callback: (entry: MigrationUnsupportedPtyEntry) => void
  ): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, entry: MigrationUnsupportedPtyEntry) =>
      callback(entry)
    ipcRenderer.on('agentStatus:migrationUnsupported', listener)
    return () => ipcRenderer.removeListener('agentStatus:migrationUnsupported', listener)
  },
  onMigrationUnsupportedClear: (callback: (data: { ptyId: string }) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, data: { ptyId: string }) => callback(data)
    ipcRenderer.on('agentStatus:migrationUnsupportedClear', listener)
    return () => ipcRenderer.removeListener('agentStatus:migrationUnsupportedClear', listener)
  },
  onLegacyWorkerTerminalRecovery: (
    callback: (data: {
      paneKey: string
      resolution: 'adopted' | 'exited' | 'rolled_back'
      ptyId?: string
    }) => void
  ): (() => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      data: {
        paneKey: string
        resolution: 'adopted' | 'exited' | 'rolled_back'
        ptyId?: string
      }
    ) => callback(data)
    ipcRenderer.on('agentStatus:legacyWorkerTerminalRecovery', listener)
    return () => ipcRenderer.removeListener('agentStatus:legacyWorkerTerminalRecovery', listener)
  },
  onRestartOffersChanged: (callback: () => void): (() => void) => {
    const listener = () => callback()
    ipcRenderer.on('agentStatus:restartOffersChanged', listener)
    return () => ipcRenderer.removeListener('agentStatus:restartOffersChanged', listener)
  },
  hasRestartOffers: (): Promise<boolean> => ipcRenderer.invoke('agentStatus:hasRestartOffers'),
  getMigrationUnsupportedSnapshot: (): Promise<MigrationUnsupportedPtyEntry[]> =>
    ipcRenderer.invoke('agentStatus:getMigrationUnsupportedSnapshot'),
  drop: (paneKey: string): void => {
    ipcRenderer.send('agentStatus:drop', paneKey)
  },
  publishListVerdicts: (update: AgentListVerdictUpdate | null): void => {
    ipcRenderer.send('agentStatus:listVerdicts', update)
  },
  reconcileEndedProcess: (paneKey: string): void => {
    ipcRenderer.send('agentStatus:reconcileEndedProcess', paneKey)
  },
  dropByTabPrefix: (tabId: string): void => {
    ipcRenderer.send('agentStatus:dropByTabPrefix', tabId)
  },
  retirePaneAuthority: (paneKey: string, retirementId?: string): void => {
    ipcRenderer.send('agentStatus:retirePaneAuthority', paneKey, retirementId)
  },
  restorePaneAuthority: (paneKey: string): void => {
    ipcRenderer.send('agentStatus:restorePaneAuthority', paneKey)
  },
  transferPaneAuthority: (args: {
    fromPaneKey: string
    toPaneKey: string
    ptyId?: string
  }): void => {
    ipcRenderer.send('agentStatus:transferPaneAuthority', args)
  }
} satisfies PreloadApi['agentStatus']
