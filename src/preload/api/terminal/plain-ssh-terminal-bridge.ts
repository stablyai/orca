import { backendUsageTransport, documentIpcEnabled } from '../../usage/backend-port-client'
import { subscribeCore } from '../core-ipc'
import { openSshStream, sendSshInput } from './ssh-terminal-ipc'
import {
  PLAIN_SSH_TERMINAL_CHANNELS,
  type PlainSshTerminalEvent,
  type PlainSshTerminalOpenResult
} from '#shared/terminal/runtime/plain-ssh-terminal'

export type PlainSshTerminalApi = {
  open: (args: {
    targetId: string
    cols: number
    rows: number
  }) => Promise<PlainSshTerminalOpenResult>
  write: (args: { sessionId: string; data: string }) => void
  resize: (args: { sessionId: string; cols: number; rows: number }) => void
  close: (args: { sessionId: string }) => void
  ack: (args: { sessionId: string; chars: number }) => void
  onPortLost?: (callback: () => void) => () => void
  onEvent: (callback: (event: PlainSshTerminalEvent) => void) => () => void
}

export const plainSshTerminalApi: PlainSshTerminalApi = {
  open: (args) => openSshStream<PlainSshTerminalOpenResult>(PLAIN_SSH_TERMINAL_CHANNELS.open, args),
  write: (args) => sendSshInput(PLAIN_SSH_TERMINAL_CHANNELS.write, args),
  resize: (args) => sendSshInput(PLAIN_SSH_TERMINAL_CHANNELS.resize, args),
  close: (args) => sendSshInput(PLAIN_SSH_TERMINAL_CHANNELS.close, args),
  ack: (args) => sendSshInput(PLAIN_SSH_TERMINAL_CHANNELS.ack, args),
  ...(documentIpcEnabled
    ? {
        onPortLost: (callback: () => void) =>
          backendUsageTransport.onConnectionChanged((connected, detail) => {
            if (!connected && !detail?.initial) {
              callback()
            }
          })
      }
    : {}),
  onEvent: (callback) => subscribeCore(PLAIN_SSH_TERMINAL_CHANNELS.event, callback)
}
