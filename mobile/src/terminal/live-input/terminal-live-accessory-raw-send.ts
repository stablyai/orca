import { getTerminalLiveAccessoryRawSendTarget } from './terminal-live-accessory-raw-send-target'
import {
  buildTerminalSendParams,
  TERMINAL_INPUT_SEND_OPTIONS
} from '../input-delivery/terminal-send-request'
import { terminalInputSend } from '../host-operations/mobile-terminal-operations'
import type { UnvalidatedRpcRequestPort } from '../../transport/rpc/unvalidated-rpc-request-port'
import type { ConnectionState } from '../../transport/connection/connection-state'

type TerminalLiveAccessoryRawSendArgs = {
  readonly sendTerminalUserInput: typeof terminalInputSend.request
  readonly client: UnvalidatedRpcRequestPort | null
  readonly targetHandle: string
  readonly activeHandle: string | null
  readonly activeSessionTabType: string | null
  readonly connState: ConnectionState
  readonly bytes: string
  readonly deviceToken: string | null
  readonly requireInteractivePrompt?: string
}

export async function sendTerminalLiveAccessoryRawBytes(
  args: TerminalLiveAccessoryRawSendArgs
): Promise<boolean> {
  // IME flush can outlive terminal selection; recheck the target afterward.
  const rawSendTarget = getTerminalLiveAccessoryRawSendTarget({
    targetHandle: args.targetHandle,
    activeHandle: args.activeHandle,
    activeSessionTabType: args.activeSessionTabType
  })
  if (!args.client || !rawSendTarget || args.connState !== 'connected') {
    return false
  }
  return args
    .sendTerminalUserInput(
      args.client,
      buildTerminalSendParams({
        terminal: rawSendTarget,
        text: args.bytes,
        enter: false,
        deviceToken: args.deviceToken,
        requireInteractivePrompt: args.requireInteractivePrompt
      }),
      TERMINAL_INPUT_SEND_OPTIONS
    )
    .then(
      (reply) => {
        return terminalInputSend.interpret(reply) === true
      },
      () => false
    )
}
