import type { BridgeTerminalKeyRail } from '../../../mobile-web-shell/bridge/native-capabilities/bridge-terminal-key'

const NO_RAIL_KEYS: BridgeTerminalKeyRail = []

/** Sessions run as the page; this keeps the app's own build of these files whole. */
export function useShellTerminalKeyRail(..._session: unknown[]): BridgeTerminalKeyRail {
  return NO_RAIL_KEYS
}
