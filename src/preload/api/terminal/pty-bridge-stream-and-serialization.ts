import type { PtySessionLifecycle } from '#shared/terminal/pty/lifecycle/pty-listed-session'
import { ipcRenderer } from 'electron'
import { subscribeToPty, sendPty } from './pty-direct-port-bridge'
import type { PtyModelRestoreNeededEvent } from '#shared/terminal/replay/pty-model-restore-marker'
import type { TerminalSideEffectBatch } from '#shared/terminal/output/terminal-side-effect-facts'
import type { PreloadApi } from '../../api-types'
import type { TerminalProcessInspection } from '#shared/terminal/pty/lifecycle/terminal-process-inspection'
import type { CodexSharedServerStatus } from '#shared/agent-launch/startup/codex-shared-server-command'
import type {
  NewerDaemonHeldScreen,
  NewerDaemonReopenResult
} from '#shared/terminal/daemon/newer-daemon-hold'

export const ptyStreamAndSerializationApi = {
  inspectProcess: (
    id: string,
    options?: {
      expectedIncarnationId?: string
      scanChildProcesses?: boolean
      includeForegroundCommandLines?: boolean
      runningWorkSinceMs?: number
      runningWorkCheckId?: string
      steadyState?: boolean
      jobMembershipOnly?: boolean
      foregroundOnly?: boolean
      /** A person is closing this terminal, so the check waits for a restarting backend. */
      closing?: boolean
    }
  ): Promise<TerminalProcessInspection> =>
    ipcRenderer.invoke('pty:inspectProcess', { id, ...options }),
  cancelRunningWorkCheck: (checkId: string): void =>
    ipcRenderer.send('pty:cancelRunningWorkCheck', checkId),
  confirmForegroundProcess: (id: string): Promise<string | null> =>
    ipcRenderer.invoke('pty:confirmForegroundProcess', { id }),
  confirmMouseTrackingStale: (id: string): Promise<boolean> =>
    ipcRenderer.invoke('pty:confirmMouseTrackingStale', { id }),
  isPromptEditorOpen: (id: string): Promise<boolean> =>
    ipcRenderer.invoke('pty:isPromptEditorOpen', { id }),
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
    return subscribeToPty('pty:data', callback)
  },
  onReplay: (callback: (data: { id: string; data: string }) => void): (() => void) => {
    return subscribeToPty('pty:replay', callback)
  },
  onModelRestoreNeeded: (callback: (event: PtyModelRestoreNeededEvent) => void): (() => void) => {
    return subscribeToPty('pty:modelRestoreNeeded', callback)
  },
  onHiddenOutputActivity: (callback: (event: { ids: string[] }) => void): (() => void) => {
    return subscribeToPty('pty:hiddenOutputActivity', callback)
  },
  onSideEffect: (callback: (batch: TerminalSideEffectBatch) => void): (() => void) => {
    return subscribeToPty('pty:sideEffect', callback)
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
      sleptLate?: true
      hostLost?: true
      hostStopping?: true
    }) => void
  ): (() => void) => {
    return subscribeToPty('pty:exit', callback)
  },
  onSpawned: (callback: (data: PtySessionLifecycle) => void): (() => void) => {
    return subscribeToPty('pty:spawned', callback)
  },
  onDetached: (callback: (data: { id: string }) => void): (() => void) => {
    return subscribeToPty('pty:detached', callback)
  },
  onHeldInputRefused: (
    callback: (data: { id: string; chars: number; reason: string }) => void
  ): (() => void) => {
    return subscribeToPty('pty:heldInputRefused', callback)
  },
  onSerializeBufferRequest: (
    callback: (data: {
      requestId: string
      ptyId: string
      opts?: { scrollbackRows?: number }
    }) => void
  ): (() => void) => {
    return subscribeToPty('pty:serializeBuffer:request', callback)
  },
  onClearBufferRequest: (callback: (data: { ptyId: string }) => void): (() => void) => {
    return subscribeToPty('pty:clearBuffer:request', callback)
  },
  onResetInputModesRequest: (callback: (data: { ptyId: string }) => void): (() => void) => {
    return subscribeToPty('pty:resetInputModes:request', callback)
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
    sendPty('pty:serializeBuffer:response', { requestId, snapshot })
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
    unkeptTerminals: () => ipcRenderer.invoke('pty:management:unkeptTerminals'),
    confirmSilentRestart: () => ipcRenderer.invoke('pty:management:confirmSilentRestart'),
    killAll: () => ipcRenderer.invoke('pty:management:killAll'),
    killOne: (session) => ipcRenderer.invoke('pty:management:killOne', session),
    killOlderHostSessions: (args) =>
      ipcRenderer.invoke('pty:management:killOlderHostSessions', args),
    restart: (confirmedNonce) => ipcRenderer.invoke('pty:management:restart', confirmedNonce),
    macTccAttribution: () => ipcRenderer.invoke('pty:management:macTccAttribution'),
    resetFolderAccess: () => ipcRenderer.invoke('pty:management:resetFolderAccess'),
    severedDaemon: () => ipcRenderer.invoke('pty:management:severedDaemon'),
    restartSeveredDaemon: (expected) =>
      ipcRenderer.invoke('pty:management:restartSeveredDaemon', expected)
  }
} satisfies Partial<PreloadApi['pty']>
