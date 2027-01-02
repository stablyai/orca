import {
  BRIDGE_CHAT_DISMISS_ZONE_GRANT,
  BRIDGE_CONNECTOR_RETURN_GRANT,
  BRIDGE_EXTERNAL_LINK_GRANT,
  BRIDGE_FAULT_GRANT,
  BRIDGE_NAVIGATE_BACK_NOTIFY
} from './bridge-frame-fields'
import type { BridgeClientMessage } from './bridge-envelope'
import {
  BRIDGE_HAPTICS_GRANT,
  BRIDGE_HAPTICS_NOTIFY
} from '../native-capabilities/bridge-haptics-notify'
import { BRIDGE_LIVENESS_PROBE_NOTIFY } from '../native-capabilities/bridge-liveness-probe-notify'
import { BRIDGE_BACK_CLAIM_NOTIFY } from '../page-lifecycle/bridge-page-back'
import { BRIDGE_PAGE_LOCATION } from '../page-lifecycle/bridge-page-location'
import { BRIDGE_SWAP_SAFE_NOTIFY } from '../page-lifecycle/bridge-app-resumed'
import { BRIDGE_CONNECTOR_RETURN_CLAIM_NOTIFY } from '../page-lifecycle/bridge-connector-return'
import { BRIDGE_CHAT_DISMISS_ZONE_NOTIFY } from '../page-geometry/bridge-chat-dismiss-zone'
import {
  BRIDGE_BOT_CHATS_LEFT_GRANT,
  BRIDGE_BOT_CHATS_LEFT_NOTIFY
} from '../page-lifecycle/bridge-bot-chats-left'
import {
  BRIDGE_THREAD_PUT_ASIDE_GRANT,
  BRIDGE_THREAD_PUT_ASIDE_NOTIFY
} from '../page-lifecycle/bridge-thread-put-aside'
import { BRIDGE_PAGE_PAINTED } from '../page-lifecycle/bridge-page-painted'
import { BRIDGE_ROUTE_PARAM_CLEAR } from '../page-lifecycle/bridge-route-update'
import {
  BRIDGE_TERMINAL_KEY_RAIL_CLAIM_NOTIFY,
  BRIDGE_TERMINAL_KEY_RAIL_GRANT
} from '../native-capabilities/bridge-terminal-key'

type BridgeNotifyName = Extract<BridgeClientMessage, { type: 'notify' }>['name']

// Require a row for every notify name; a string-keyed table would let missing rows act as ungated capabilities.
// Names and grants differ: navigate-back uses navigate, while native.haptics.trigger uses haptics. Protocol-owned document reports remain ungated.
const BRIDGE_NOTIFY_GRANTS: Readonly<Record<BridgeNotifyName, string | null>> = {
  foreground: null,
  terminalViewport: null,
  [BRIDGE_ROUTE_PARAM_CLEAR]: null,
  [BRIDGE_PAGE_PAINTED]: null,
  [BRIDGE_BACK_CLAIM_NOTIFY]: null,
  [BRIDGE_PAGE_LOCATION]: null,
  [BRIDGE_SWAP_SAFE_NOTIFY]: null,
  navigate: 'navigate',
  [BRIDGE_NAVIGATE_BACK_NOTIFY]: 'navigate',
  storage: 'storage',
  [BRIDGE_EXTERNAL_LINK_GRANT]: BRIDGE_EXTERNAL_LINK_GRANT,
  [BRIDGE_FAULT_GRANT]: BRIDGE_FAULT_GRANT,
  [BRIDGE_HAPTICS_NOTIFY]: BRIDGE_HAPTICS_GRANT,
  [BRIDGE_TERMINAL_KEY_RAIL_CLAIM_NOTIFY]: BRIDGE_TERMINAL_KEY_RAIL_GRANT,
  [BRIDGE_CONNECTOR_RETURN_CLAIM_NOTIFY]: BRIDGE_CONNECTOR_RETURN_GRANT,
  [BRIDGE_CHAT_DISMISS_ZONE_NOTIFY]: BRIDGE_CHAT_DISMISS_ZONE_GRANT,
  [BRIDGE_THREAD_PUT_ASIDE_NOTIFY]: BRIDGE_THREAD_PUT_ASIDE_GRANT,
  [BRIDGE_BOT_CHATS_LEFT_NOTIFY]: BRIDGE_BOT_CHATS_LEFT_GRANT,
  [BRIDGE_LIVENESS_PROBE_NOTIFY]: null
}

export type BridgeNotifyRefusal = 'before-ready' | 'ungranted'

// Distinguish no established session from an established session lacking this grant; never serve either merely because a name is recognized.
export function bridgeNotifyRefusal(args: {
  name: BridgeNotifyName
  initSent: boolean
  granted: readonly string[]
}): BridgeNotifyRefusal | null {
  if (!args.initSent) {
    return 'before-ready'
  }
  const grant = BRIDGE_NOTIFY_GRANTS[args.name]
  return grant !== null && !args.granted.includes(grant) ? 'ungranted' : null
}
