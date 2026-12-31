/**
 * Terminals an older Orca's relay still runs, reached through main's legacy relay bridge.
 * COMPAT(legacy-relay-bridge): revisit 2027-01-15. Desktop-only; web clients leave it undefined.
 */
import { ipcRenderer } from 'electron'
import { documentIpcEnabled, onPortOpen } from '../../usage/backend-port-client'
import { subscribeCore } from '../core-ipc'
import { openSshStream, sendSshInput } from '../terminal/ssh-terminal-ipc'
import {
  LEGACY_RELAY_BRIDGE_CHANNELS as CHANNELS,
  type LegacyRelayBridgeAttachResult,
  type LegacyRelayBridgeCloseResult,
  type LegacyRelayBridgedPane
} from '#shared/remote-runtime/relay/legacy-relay-bridge-contract'

export type LegacyRelayBridgeApi = {
  listPanes: () => Promise<LegacyRelayBridgedPane[]>
  /** `replayInStream`: the screen arrives as an `onReplay` in output order, and the reply's is empty. */
  attach: (args: {
    ptyId: string
    replayInStream?: boolean
  }) => Promise<LegacyRelayBridgeAttachResult>
  write: (args: { ptyId: string; data: string }) => void
  resize: (args: { ptyId: string; cols: number; rows: number }) => void
  detach: (args: { ptyId: string; acquisitionId: number }) => void
  close: (args: { ptyId: string }) => Promise<LegacyRelayBridgeCloseResult>
  setOutputPaused: (args: { ptyId: string; paused: boolean; replayNeeded?: boolean }) => void
  onPortReplaced?: (callback: () => void) => () => void
  onPanes: (callback: (panes: LegacyRelayBridgedPane[]) => void) => () => void
  onData: (callback: (event: { ptyId: string; data: string }) => void) => () => void
  onReplay: (callback: (event: { ptyId: string; replay: string }) => void) => () => void
  onExit: (callback: (event: { ptyId: string; code: number }) => void) => () => void
}

export const legacyRelayBridgeApi: LegacyRelayBridgeApi = {
  listPanes: () => ipcRenderer.invoke(CHANNELS.listPanes),
  attach: (args) => openSshStream<LegacyRelayBridgeAttachResult>(CHANNELS.attach, args),
  write: (args) => sendSshInput(CHANNELS.write, args),
  resize: (args) => sendSshInput(CHANNELS.resize, args),
  detach: (args) => sendSshInput(CHANNELS.detach, args),
  close: (args) => ipcRenderer.invoke(CHANNELS.close, args),
  setOutputPaused: (args) => sendSshInput(CHANNELS.setOutputPaused, args),
  ...(documentIpcEnabled
    ? {
        onPortReplaced: (callback: () => void) =>
          onPortOpen((replacement, restarted) => {
            if (replacement && !restarted) {
              callback()
            }
          })
      }
    : {}),
  onPanes: (callback) => subscribeCore(CHANNELS.panes, callback),
  onData: (callback) => subscribeCore(CHANNELS.data, callback),
  onReplay: (callback) => subscribeCore(CHANNELS.replay, callback),
  onExit: (callback) => subscribeCore(CHANNELS.exit, callback)
}
