import type { PtyIpcSurface } from '../../../runtime/terminal/pty/pty-host-bindings'

const PTY_IPC_HANDLE_CHANNELS = [
  'pty:spawn',
  'pty:attachPane',
  'pty:moveLeafToNewTab',
  'pty:kill',
  'pty:killFenced',
  'pty:sleepAdmitted',
  'pty:listSessions',
  'pty:hasPty',
  'pty:hasChildProcesses',
  'pty:getForegroundProcess',
  'pty:inspectProcess',
  'pty:confirmForegroundProcess',
  'pty:confirmMouseTrackingStale',
  'pty:isPromptEditorOpen',
  'pty:isCodexOnSharedServer',
  'pty:disableCodexSharedServerAutoStart',
  'pty:stopCodexSharedServer',
  'pty:openedBeforeClaudeAccounts',
  'pty:claudeDiffPanelMayAutoOpen',
  'pty:readNewerDaemonHeldScreen',
  'pty:reopenNewerDaemonTerminals',
  'pty:getCwd',
  'pty:getSize',
  'pty:getAuthoritativeBufferSnapshotCapabilities',
  'pty:declarePendingPaneSerializer',
  'pty:settlePaneSerializer',
  'pty:clearPendingPaneSerializer',
  'pty:reportRendererSerializerReady',
  'pty:getMainBufferSnapshot',
  'pty:getPlaceholderImages',
  'pty:sideEffectSnapshot',
  'pty:getRendererDeliveryDebugSnapshot',
  'pty:resetRendererDeliveryDebug',
  'pty:reportRendererDeliveryState',
  'pty:writeAccepted',
  'pty:evaluateDraftHook'
] as const

const PTY_IPC_ON_CHANNELS = [
  'pty:write',
  'pty:ackColdRestore',
  'pty:hiddenOutputRestoreApplied',
  'pty:ackData',
  'pty:deliveryResyncResponse',
  'pty:serializeBuffer:response'
] as const

export function clearPtyIpcChannels(ipcMain: PtyIpcSurface): void {
  for (const channel of PTY_IPC_HANDLE_CHANNELS) {
    ipcMain.removeHandler(channel)
  }
  for (const channel of PTY_IPC_ON_CHANNELS) {
    ipcMain.removeAllListeners(channel)
  }
}
