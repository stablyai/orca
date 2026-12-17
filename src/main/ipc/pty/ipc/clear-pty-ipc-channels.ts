import type { PtyIpcSurface } from '../pty-host-bindings'

const PTY_BOOTSTRAP_HANDLES = [
  'pty:writeAccepted',
  'pty:listSessions',
  'pty:hasPty',
  'pty:hasChildProcesses',
  'pty:getForegroundProcess',
  'pty:inspectProcess',
  'pty:confirmForegroundProcess',
  'pty:getCwd',
  'pty:getSize',
  'pty:getAuthoritativeBufferSnapshotCapabilities',
  'pty:declarePendingPaneSerializer',
  'pty:settlePaneSerializer',
  'pty:clearPendingPaneSerializer',
  'pty:reportRendererSerializerReady'
] as const

export const PTY_IPC_HANDLE_CHANNELS = [
  'pty:getTerminalAttention',
  'pty:spawn',
  'pty:attachPane',
  'pty:moveLeafToNewTab',
  'pty:kill',
  'pty:killFenced',
  'pty:sleepAdmitted',
  'pty:isCodexOnSharedServer',
  'pty:disableCodexSharedServerAutoStart',
  'pty:stopCodexSharedServer',
  'pty:openedBeforeClaudeAccounts',
  'pty:claudeDiffPanelMayAutoOpen',
  'pty:readNewerDaemonHeldScreen',
  'pty:reopenNewerDaemonTerminals',
  'pty:getMainBufferSnapshot',
  'pty:sideEffectSnapshot',
  'pty:getRendererDeliveryDebugSnapshot',
  'pty:resetRendererDeliveryDebug',
  'pty:reportRendererDeliveryState',
  'pty:evaluateDraftHook'
] as const

export const PTY_IPC_ON_CHANNELS = [
  'pty:noteUserInput',
  'pty:setActiveRendererPty',
  'pty:setRendererPtyVisible',
  'pty:setHiddenRendererPty',
  'pty:setPtyDeliveryInterest',
  'pty:signal',
  'pty:clearBuffer',
  'pty:resetInputModes',
  'pty:rendererDispatcherReady',
  'pty:ackColdRestore',
  'pty:hiddenOutputRestoreApplied',
  'pty:ackData',
  'pty:deliveryResyncResponse',
  'pty:serializeBuffer:response'
] as const

export function clearPtyIpcChannels(ipcMain: PtyIpcSurface): void {
  for (const channel of [...PTY_BOOTSTRAP_HANDLES, ...PTY_IPC_HANDLE_CHANNELS]) {
    ipcMain.removeHandler(channel)
  }
  for (const channel of [
    ...PTY_IPC_ON_CHANNELS,
    'pty:resize',
    'pty:reportGeometry',
    'pty:claimViewport',
    'pty:write'
  ]) {
    ipcMain.removeAllListeners(channel)
  }
}
