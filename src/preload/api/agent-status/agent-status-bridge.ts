import { ipcRenderer } from 'electron'
import type {
  AgentStatusCacheIdentity,
  AgentStatusClearIpcPayload,
  AgentStatusIpcPayload,
  MigrationUnsupportedPtyEntry
} from '../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { AgentInterruptInferenceRequest } from '../../../shared/agent-status/lifecycle/agent-interrupt-intent'
import type { AgentQuestionAnsweredInferenceRequest } from '../../../shared/agent-status/lifecycle/agent-question-answered-intent'
import type { AgentListVerdictUpdate } from '../../../shared/agent-status/presentation/agent-list-status'
import type { PreloadApi } from '../../api-types'

const setCallbacks = new Set<(data: AgentStatusIpcPayload) => void>()
const clearCallbacks = new Set<(data: AgentStatusClearIpcPayload) => void>()
let directPort: MessagePort | null = null
let directPortInstalled = false
let directPortRequested = false

function dispatchSet(data: AgentStatusIpcPayload): void {
  for (const callback of setCallbacks) {
    callback(data)
  }
}

function dispatchClear(data: AgentStatusClearIpcPayload): void {
  for (const callback of clearCallbacks) {
    callback(data)
  }
}

type DirectPortMessage =
  | { type: 'set'; payload: AgentStatusIpcPayload }
  | { type: 'clear'; payload: AgentStatusClearIpcPayload }

function isDirectPortMessage(value: unknown): value is DirectPortMessage {
  if (!value || typeof value !== 'object' || !('type' in value) || !('payload' in value)) {
    return false
  }
  return value.type === 'set' || value.type === 'clear'
}

function ensureDirectPortBridge(): void {
  if (!directPortInstalled) {
    directPortInstalled = true
    ipcRenderer.on('agentStatus:port', (event) => {
      const port = event.ports[0]
      if (!port) {
        return
      }
      if (directPort) {
        try {
          directPort.close()
        } catch {
          // Port already closed.
        }
      }
      directPort = port
      port.onmessage = (messageEvent) => {
        if (!isDirectPortMessage(messageEvent.data)) {
          return
        }
        if (messageEvent.data.type === 'set') {
          dispatchSet(messageEvent.data.payload)
        } else {
          dispatchClear(messageEvent.data.payload)
        }
      }
      port.start()
    })
  }
  if (!directPortRequested) {
    directPortRequested = true
    ipcRenderer.send('agentStatus:requestPort')
  }
}

export const agentStatusApi = {
  onSet: (callback: (data: AgentStatusIpcPayload) => void): (() => void) => {
    ensureDirectPortBridge()
    setCallbacks.add(callback)
    const listener = (_event: Electron.IpcRendererEvent, data: AgentStatusIpcPayload) =>
      callback(data)
    ipcRenderer.on('agentStatus:set', listener)
    return () => {
      setCallbacks.delete(callback)
      ipcRenderer.removeListener('agentStatus:set', listener)
    }
  },
  onClear: (callback: (data: AgentStatusClearIpcPayload) => void): (() => void) => {
    ensureDirectPortBridge()
    clearCallbacks.add(callback)
    const listener = (_event: Electron.IpcRendererEvent, data: AgentStatusClearIpcPayload) =>
      callback(data)
    ipcRenderer.on('agentStatus:clear', listener)
    return () => {
      clearCallbacks.delete(callback)
      ipcRenderer.removeListener('agentStatus:clear', listener)
    }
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
  dropPersisted: (identity: AgentStatusCacheIdentity): void => {
    ipcRenderer.send('agentStatus:dropPersisted', identity)
  },
  dropPersistedBatch: (identities: readonly AgentStatusCacheIdentity[]): void => {
    ipcRenderer.send('agentStatus:dropPersistedBatch', identities)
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
