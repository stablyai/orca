import type { PtySessionLifecycle } from '../../../shared/terminal/pty/lifecycle/pty-listed-session'
import { ipcRenderer } from 'electron'
import { subscribeToIpc } from '../subscribe-to-ipc'
import type { PtyModelRestoreNeededEvent } from '../../../shared/terminal/replay/pty-model-restore-marker'
import type { TerminalSideEffectBatch } from '../../../shared/terminal/output/terminal-side-effect-facts'
import type { PreloadApi } from '../../api-types'
import type { TerminalProcessInspection } from '../../../shared/terminal/pty/lifecycle/terminal-process-inspection'
import type { CodexSharedServerStatus } from '../../../shared/agent-launch/startup/codex-shared-server-command'
import type {
  NewerDaemonHeldScreen,
  NewerDaemonReopenResult
} from '../../../shared/terminal/daemon/newer-daemon-hold'

export const ptyStreamAndSerializationApi = {
  inspectProcess: (
    id: string,
    options?: {
      expectedIncarnationId?: string
      scanChildProcesses?: boolean
      runningWorkSinceMs?: number
      runningWorkCheckId?: string
      steadyState?: boolean
      jobMembershipOnly?: boolean
      foregroundOnly?: boolean
    }
  ): Promise<TerminalProcessInspection> =>
    ipcRenderer.invoke('pty:inspectProcess', { id, ...options }),
  cancelRunningWorkCheck: (checkId: string): void =>
    ipcRenderer.send('pty:cancelRunningWorkCheck', checkId),
  confirmForegroundProcess: (id: string): Promise<string | null> =>
    ipcRenderer.invoke('pty:confirmForegroundProcess', { id }),
  isCodexOnSharedServer: (id: string): Promise<CodexSharedServerStatus> =>
    ipcRenderer.invoke('pty:isCodexOnSharedServer', { id }),
  disableCodexSharedServerAutoStart: (id: string): Promise<boolean> =>
    ipcRenderer.invoke('pty:disableCodexSharedServerAutoStart', { id }),
  stopCodexSharedServer: (id: string): Promise<boolean> =>
    ipcRenderer.invoke('pty:stopCodexSharedServer', { id }),
  openedBeforeClaudeAccounts: (
    id: string,
    target: { runtime: 'host' } | { runtime: 'wsl'; wslDistro: string }
  ): Promise<boolean> => ipcRenderer.invoke('pty:openedBeforeClaudeAccounts', { id, target }),
  claudeDiffPanelMayAutoOpen: (
    id: string,
    target: { runtime: 'host' } | { runtime: 'wsl'; wslDistro: string }
  ): Promise<boolean> => ipcRenderer.invoke('pty:claudeDiffPanelMayAutoOpen', { id, target }),
  readNewerDaemonHeldScreen: (sessionId: string): Promise<NewerDaemonHeldScreen | null> =>
    ipcRenderer.invoke('pty:readNewerDaemonHeldScreen', { sessionId }),
  reopenNewerDaemonTerminals: (): Promise<NewerDaemonReopenResult> =>
    ipcRenderer.invoke('pty:reopenNewerDaemonTerminals'),
  getCwd: (id: string): Promise<string> => ipcRenderer.invoke('pty:getCwd', { id }),
  getSize: (id: string): Promise<{ cols: number; rows: number } | null> =>
    ipcRenderer.invoke('pty:getSize', { id }),
  onData: (
    callback: (data: {
      id: string
      data: string
      seq?: number
      rawLength?: number
      transformed?: boolean
      background?: boolean
      droppedOutput?: boolean
      midEscape?: true | 'unknown'
    }) => void
  ): (() => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      data: {
        id: string
        data: string
        seq?: number
        rawLength?: number
        transformed?: boolean
        background?: boolean
        droppedOutput?: boolean
        midEscape?: true | 'unknown'
      }
    ) => callback(data)
    return subscribeToIpc('pty:data', listener)
  },
  onReplay: (callback: (data: { id: string; data: string }) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, data: { id: string; data: string }) =>
      callback(data)
    return subscribeToIpc('pty:replay', listener)
  },
  onModelRestoreNeeded: (callback: (event: PtyModelRestoreNeededEvent) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, event: PtyModelRestoreNeededEvent) =>
      callback(event)
    return subscribeToIpc('pty:modelRestoreNeeded', listener)
  },
  onHiddenOutputActivity: (callback: (event: { ids: string[] }) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, event: { ids: string[] }) =>
      callback(event)
    return subscribeToIpc('pty:hiddenOutputActivity', listener)
  },
  onSideEffect: (callback: (batch: TerminalSideEffectBatch) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, batch: TerminalSideEffectBatch) =>
      callback(batch)
    return subscribeToIpc('pty:sideEffect', listener)
  },
  getSideEffectSnapshot: (id: string): Promise<TerminalSideEffectBatch | null> =>
    ipcRenderer.invoke('pty:sideEffectSnapshot', { id }),
  onExit: (
    callback: (data: {
      id: string
      code: number
      preserveRendererBinding?: boolean
      incarnationId?: string
      hostId?: string
      ptySourceDisowned?: true
      replacedByRestart?: true
      hostLost?: true
    }) => void
  ): (() => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      data: {
        id: string
        code: number
        preserveRendererBinding?: boolean
        incarnationId?: string
        hostId?: string
        ptySourceDisowned?: true
        replacedByRestart?: true
        hostLost?: true
      }
    ) => callback(data)
    return subscribeToIpc('pty:exit', listener)
  },
  onSpawned: (callback: (data: PtySessionLifecycle) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, data: PtySessionLifecycle) =>
      callback(data)
    return subscribeToIpc('pty:spawned', listener)
  },
  onDetached: (callback: (data: { id: string }) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, data: { id: string }) => callback(data)
    return subscribeToIpc('pty:detached', listener)
  },
  onHeldInputRefused: (
    callback: (data: { id: string; chars: number; reason: string }) => void
  ): (() => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      data: { id: string; chars: number; reason: string }
    ) => callback(data)
    return subscribeToIpc('pty:heldInputRefused', listener)
  },
  onSerializeBufferRequest: (
    callback: (data: {
      requestId: string
      ptyId: string
      opts?: { scrollbackRows?: number }
    }) => void
  ): (() => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      data: {
        requestId: string
        ptyId: string
        opts?: { scrollbackRows?: number }
      }
    ) => callback(data)
    return subscribeToIpc('pty:serializeBuffer:request', listener)
  },
  onClearBufferRequest: (callback: (data: { ptyId: string }) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, data: { ptyId: string }) => callback(data)
    return subscribeToIpc('pty:clearBuffer:request', listener)
  },
  onResetInputModesRequest: (callback: (data: { ptyId: string }) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, data: { ptyId: string }) => callback(data)
    return subscribeToIpc('pty:resetInputModes:request', listener)
  },
  sendSerializedBuffer: (
    requestId: string,
    snapshot: {
      data: string
      cols: number
      rows: number
      seq?: number
      lastTitle?: string
      kittyKeyboardFlags?: number
    } | null
  ): void => {
    ipcRenderer.send('pty:serializeBuffer:response', { requestId, snapshot })
  },
  declarePendingPaneSerializer: (paneKey: string): Promise<number> =>
    ipcRenderer.invoke('pty:declarePendingPaneSerializer', { paneKey }),
  settlePaneSerializer: (paneKey: string, gen: number): Promise<void> =>
    ipcRenderer.invoke('pty:settlePaneSerializer', { paneKey, gen }),
  clearPendingPaneSerializer: (paneKey: string, gen: number): Promise<void> =>
    ipcRenderer.invoke('pty:clearPendingPaneSerializer', { paneKey, gen }),
  reportRendererSerializerReady: (ptyId: string): Promise<void> =>
    ipcRenderer.invoke('pty:reportRendererSerializerReady', { ptyId }),
  management: {
    asyncIoHealth: () => ipcRenderer.invoke('pty:management:asyncIoHealth'),
    listSessions: () => ipcRenderer.invoke('pty:management:listSessions'),
    killAll: () => ipcRenderer.invoke('pty:management:killAll'),
    killOne: (args: { sessionId: string }) => ipcRenderer.invoke('pty:management:killOne', args),
    restart: () => ipcRenderer.invoke('pty:management:restart'),
    macTccAttribution: () => ipcRenderer.invoke('pty:management:macTccAttribution'),
    resetFolderAccess: () => ipcRenderer.invoke('pty:management:resetFolderAccess'),
    severedDaemon: () => ipcRenderer.invoke('pty:management:severedDaemon'),
    restartSeveredDaemon: (expected) =>
      ipcRenderer.invoke('pty:management:restartSeveredDaemon', expected)
  }
} satisfies Partial<PreloadApi['pty']>
