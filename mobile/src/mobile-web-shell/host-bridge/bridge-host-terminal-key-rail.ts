// Per-document terminal key-rail claim and send guard: only a live document holding a matching
// inputOwner claim receives key presses from the shell's native rail.
import {
  BRIDGE_TERMINAL_KEY_FRAME,
  type BridgeTerminalKeyId,
  type BridgeTerminalToolbar
} from '../bridge/native-capabilities/bridge-terminal-key'
import type { BridgeHostMessage } from '../bridge/protocol/bridge-envelope'
import { BRIDGE_PROTOCOL_VERSION } from '../bridge/protocol/bridge-frame-fields'
import type { BridgeSessionBack } from './bridge-host-back'

export type BridgeHostTerminalKeyRail = {
  readonly readClaim: (
    claimed: boolean,
    inputOwner?: string,
    toolbar?: BridgeTerminalToolbar
  ) => void
  readonly send: (key: BridgeTerminalKeyId, inputOwner?: string) => boolean
  readonly retained: () => Pick<BridgeSessionBack, 'terminalKeyRailClaim'>
}

export function createBridgeHostTerminalKeyRail(args: {
  send: (frame: BridgeHostMessage) => void
  deliverable: () => boolean
  onClaim?: (claimed: boolean, inputOwner?: string, toolbar?: BridgeTerminalToolbar) => void
  established?: BridgeSessionBack['terminalKeyRailClaim']
}): BridgeHostTerminalKeyRail {
  let owner = args.established?.inputOwner
  let claimed = args.established !== undefined
  return {
    readClaim: (next, inputOwner, toolbar) => {
      claimed = next
      owner = next ? inputOwner : undefined
      args.onClaim?.(next, inputOwner, toolbar)
    },
    send: (key, inputOwner) => {
      if (!claimed || inputOwner !== owner || !args.deliverable()) {
        return false
      }
      args.send({ v: BRIDGE_PROTOCOL_VERSION, type: BRIDGE_TERMINAL_KEY_FRAME, key, inputOwner })
      return true
    },
    retained: () => (claimed ? { terminalKeyRailClaim: { inputOwner: owner } } : {})
  }
}
