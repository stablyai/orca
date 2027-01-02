import {
  BRIDGE_BOT_CHATS_LEFT_GRANT,
  BRIDGE_BOT_CHATS_LEFT_NOTIFY,
  type BotChatsLeft
} from '../page-lifecycle/bridge-bot-chats-left'
import {
  BRIDGE_THREAD_PUT_ASIDE_GRANT,
  BRIDGE_THREAD_PUT_ASIDE_NOTIFY,
  ThreadPutAsideSchema,
  type ThreadPutAside
} from '../page-lifecycle/bridge-thread-put-aside'
import type { BridgeTerminalToolbar } from '../native-capabilities/bridge-terminal-key'
import type { ForegroundNudgeReason } from '../../../transport/connection/connection-state'
import {
  BRIDGE_WORKSPACE_PEER_ROUTES_GRANT,
  acceptsWorkspacePeerHref
} from '../page-lifecycle/workspace-peer-route-support'
import {
  BRIDGE_CHAT_DISMISS_ZONE_GRANT,
  BRIDGE_CONNECTOR_RETURN_GRANT,
  BRIDGE_CONTAINED_FAULT_GRANT,
  BRIDGE_EXTERNAL_LINK_GRANT,
  BRIDGE_FAULT_GRANT,
  BRIDGE_NAVIGATE_BACK_NOTIFY,
  BRIDGE_PROTOCOL_VERSION,
  bridgeExternalLinkMaxChars
} from '../protocol/bridge-frame-fields'
import type { BridgeClientMessage } from '../protocol/bridge-envelope'
import { readBridgeExternalLinkUrl } from '../protocol/bridge-caps'
import {
  BRIDGE_HAPTICS_GRANT,
  BRIDGE_HAPTICS_NOTIFY,
  type BridgeHapticsKind
} from '../native-capabilities/bridge-haptics-notify'
import { captureBridgeError } from '../protocol/bridge-error-capture'
import { BRIDGE_LIVENESS_PROBE_NOTIFY } from '../native-capabilities/bridge-liveness-probe-notify'
import { BRIDGE_BACK_CLAIM_NOTIFY } from '../page-lifecycle/bridge-page-back'
import { BRIDGE_PAGE_LOCATION } from '../page-lifecycle/bridge-page-location'
import { BRIDGE_SWAP_SAFE_NOTIFY } from '../page-lifecycle/bridge-app-resumed'
import { BRIDGE_CONNECTOR_RETURN_CLAIM_NOTIFY } from '../page-lifecycle/bridge-connector-return'
import {
  BRIDGE_CHAT_DISMISS_ZONE_NOTIFY,
  type BridgeChatDismissZone
} from '../page-geometry/bridge-chat-dismiss-zone'
import type { ConnectorLinkSource } from '#shared/connectors/connector-return-link-url'
import { BRIDGE_PAGE_PAINTED } from '../page-lifecycle/bridge-page-painted'
import { pageFaultStacks } from '../protocol/bridge-page-fault-stacks'
import {
  BRIDGE_TERMINAL_KEY_RAIL_CLAIM_NOTIFY,
  BRIDGE_TERMINAL_KEY_RAIL_GRANT
} from '../native-capabilities/bridge-terminal-key'

// Ungated calls before init expose mount-order bugs; calls after close stay inert for teardown compatibility. Gated calls return false when no session/grant exists.
// Fault reporting must never throw from its error-boundary caller; it reads the session without requiring one.
type BridgeClientNotificationDeps = {
  send: (frame: BridgeClientMessage) => boolean
  requireSession: () => void
  isClosed: () => boolean
  hasGrant: (name: string) => boolean
}

export type BridgeClientNotifications = {
  updateTerminalSubscriptionViewport: (
    terminal: string,
    viewport: { cols: number; rows: number }
  ) => void
  notifyForeground: (reason?: ForegroundNudgeReason) => void
  notifyNavigate: (href: string, replace?: boolean) => boolean
  notifyNavigateBack: () => boolean
  notifyExternalLink: (url: string) => boolean
  notifyStorageWrite: (key: string, value: string | null, writeId?: number) => boolean
  notifyHaptics: (kind: BridgeHapticsKind) => boolean
  notifyLivenessProbe: () => void
  notifyPageFault: (error: unknown, componentStack?: string | null, contained?: true) => boolean
  notifyPagePainted: () => void
  notifyBackClaim: (claimed: boolean) => void
  notifyPageLocation: (href: string, trail?: string[]) => void
  notifySwapSafe: (safe: boolean, round: number) => void
  notifyTerminalKeyRailClaim: (
    claimed: boolean,
    inputOwner?: string,
    toolbar?: BridgeTerminalToolbar
  ) => void
  notifyConnectorReturnClaim: (sources: readonly ConnectorLinkSource[], reassert?: boolean) => void
  notifyChatDismissZone: (zone: BridgeChatDismissZone | null) => void
  notifyThreadPutAside: (thread: ThreadPutAside) => boolean
  notifyBotChatsLeft: (left: BotChatsLeft) => void
}

export function createBridgeClientNotifications(
  deps: BridgeClientNotificationDeps
): BridgeClientNotifications {
  function post(frame: BridgeClientMessage): boolean {
    deps.requireSession()
    return deps.isClosed() ? false : deps.send(frame)
  }

  return {
    updateTerminalSubscriptionViewport: (terminal, viewport) => {
      post({
        v: BRIDGE_PROTOCOL_VERSION,
        type: 'notify',
        name: 'terminalViewport',
        terminal,
        cols: viewport.cols,
        rows: viewport.rows
      })
    },
    notifyForeground: (reason) => {
      post({
        v: BRIDGE_PROTOCOL_VERSION,
        type: 'notify',
        name: 'foreground',
        ...(reason === undefined ? {} : { reason })
      })
    },
    // Check grants before reporting navigation accepted; the closed shell notify union would otherwise drop the frame.
    notifyNavigate: (href, replace = false) =>
      deps.hasGrant('navigate') &&
      acceptsWorkspacePeerHref(href, deps.hasGrant(BRIDGE_WORKSPACE_PEER_ROUTES_GRANT)) &&
      post({
        v: BRIDGE_PROTOCOL_VERSION,
        type: 'notify',
        name: 'navigate',
        href,
        ...(replace ? { replace: true } : {})
      }),
    // navigate-back uses the navigate grant; a same-named grant is not a capability this protocol declares.
    notifyNavigateBack: () =>
      deps.hasGrant('navigate') &&
      post({ v: BRIDGE_PROTOCOL_VERSION, type: 'notify', name: BRIDGE_NAVIGATE_BACK_NOTIFY }),
    // Reject URL schemes before posting so false tells the caller its tap went nowhere.
    notifyExternalLink: (url) => {
      if (!deps.hasGrant(BRIDGE_EXTERNAL_LINK_GRANT)) {
        return false
      }
      // Send the normalized URL the parser checked; stripped controls can make it differ from caller text.
      const target = readBridgeExternalLinkUrl(url, bridgeExternalLinkMaxChars(deps.hasGrant))
      if (target === null) {
        return false
      }
      return post({
        v: BRIDGE_PROTOCOL_VERSION,
        type: 'notify',
        name: BRIDGE_EXTERNAL_LINK_GRANT,
        url: target
      })
    },
    // Use native app storage: Android disables page localStorage and iOS scopes it to the session, so page-local pins would vanish on remount.
    notifyStorageWrite: (key, value, writeId) =>
      deps.hasGrant('storage') &&
      post({ v: BRIDGE_PROTOCOL_VERSION, type: 'notify', name: 'storage', key, value, writeId }),
    // Return haptic refusal without logging per-row warnings.
    notifyHaptics: (kind) =>
      deps.hasGrant(BRIDGE_HAPTICS_GRANT) &&
      post({ v: BRIDGE_PROTOCOL_VERSION, type: 'notify', name: BRIDGE_HAPTICS_NOTIFY, kind }),
    notifyLivenessProbe: () => {
      post({ v: BRIDGE_PROTOCOL_VERSION, type: 'notify', name: BRIDGE_LIVENESS_PROBE_NOTIFY })
    },
    notifyPageFault: (error, componentStack, contained) => {
      if (
        deps.isClosed() ||
        !deps.hasGrant(contained ? BRIDGE_CONTAINED_FAULT_GRANT : BRIDGE_FAULT_GRANT)
      ) {
        return false
      }
      return deps.send({
        v: BRIDGE_PROTOCOL_VERSION,
        type: 'notify',
        name: BRIDGE_FAULT_GRANT,
        error: captureBridgeError(error),
        ...pageFaultStacks(error, componentStack),
        ...(contained ? { contained } : {})
      })
    },
    notifyPagePainted: () => {
      post({ v: BRIDGE_PROTOCOL_VERSION, type: 'notify', name: BRIDGE_PAGE_PAINTED })
    },
    notifyBackClaim: (claimed) => {
      post({ v: BRIDGE_PROTOCOL_VERSION, type: 'notify', name: BRIDGE_BACK_CLAIM_NOTIFY, claimed })
    },
    notifyPageLocation: (href, trail) => {
      post({
        v: BRIDGE_PROTOCOL_VERSION,
        type: 'notify',
        name: BRIDGE_PAGE_LOCATION,
        href,
        ...(trail ? { trail } : {})
      })
    },
    notifySwapSafe: (safe, round) => {
      post({
        v: BRIDGE_PROTOCOL_VERSION,
        type: 'notify',
        name: BRIDGE_SWAP_SAFE_NOTIFY,
        safe,
        round
      })
    },
    // Only to a shell that granted the rail: any other refuses the name, and has no rail to draw.
    notifyTerminalKeyRailClaim: (claimed, inputOwner, toolbar) => {
      if (deps.hasGrant(BRIDGE_TERMINAL_KEY_RAIL_GRANT)) {
        post({
          v: BRIDGE_PROTOCOL_VERSION,
          type: 'notify',
          name: BRIDGE_TERMINAL_KEY_RAIL_CLAIM_NOTIFY,
          ...(inputOwner === undefined ? {} : { inputOwner }),
          ...(toolbar === undefined ? {} : { toolbar }),
          claimed
        })
      }
    },
    notifyConnectorReturnClaim: (sources, reassert) => {
      if (deps.hasGrant(BRIDGE_CONNECTOR_RETURN_GRANT)) {
        post({
          v: BRIDGE_PROTOCOL_VERSION,
          type: 'notify',
          name: BRIDGE_CONNECTOR_RETURN_CLAIM_NOTIFY,
          sources: [...sources],
          ...(reassert ? { reassert: true } : {})
        })
      }
    },
    notifyChatDismissZone: (zone) => {
      if (deps.hasGrant(BRIDGE_CHAT_DISMISS_ZONE_GRANT)) {
        post({
          v: BRIDGE_PROTOCOL_VERSION,
          type: 'notify',
          name: BRIDGE_CHAT_DISMISS_ZONE_NOTIFY,
          zone
        })
      }
    },
    notifyThreadPutAside: (thread) =>
      deps.hasGrant(BRIDGE_THREAD_PUT_ASIDE_GRANT) &&
      // The shell drops a frame it can't read, and the caller is about to leave on the strength of this.
      ThreadPutAsideSchema.safeParse(thread).success &&
      post({
        v: BRIDGE_PROTOCOL_VERSION,
        type: 'notify',
        name: BRIDGE_THREAD_PUT_ASIDE_NOTIFY,
        thread
      }),
    notifyBotChatsLeft: (left) => {
      if (deps.hasGrant(BRIDGE_BOT_CHATS_LEFT_GRANT)) {
        post({
          v: BRIDGE_PROTOCOL_VERSION,
          type: 'notify',
          name: BRIDGE_BOT_CHATS_LEFT_NOTIFY,
          left
        })
      }
    }
  }
}
