import { acceptsWorkspacePeerHref } from '../bridge/page-lifecycle/workspace-peer-route-support'
import type { BridgeTerminalToolbar } from '../bridge/native-capabilities/bridge-terminal-key'
import {
  BRIDGE_MAX_EXTERNAL_LINK_CHARS,
  readBridgeExternalLinkUrl
} from '../bridge/protocol/bridge-caps'
import {
  BRIDGE_EXTERNAL_LINK_GRANT,
  BRIDGE_FAULT_GRANT,
  BRIDGE_NAVIGATE_BACK_NOTIFY
} from '../bridge/protocol/bridge-frame-fields'
import type { BridgeClientMessage } from '../bridge/protocol/bridge-envelope'
import type { BridgeInitRoute } from '../bridge/protocol/bridge-init-route'
import { BRIDGE_HAPTICS_NOTIFY } from '../bridge/native-capabilities/bridge-haptics-notify'
import { BRIDGE_LIVENESS_PROBE_NOTIFY } from '../bridge/native-capabilities/bridge-liveness-probe-notify'
import { bridgeNotifyRefusal } from '../bridge/protocol/bridge-notify-grants'
import { BRIDGE_BACK_CLAIM_NOTIFY } from '../bridge/page-lifecycle/bridge-page-back'
import { BRIDGE_PAGE_LOCATION } from '../bridge/page-lifecycle/bridge-page-location'
import { BRIDGE_SWAP_SAFE_NOTIFY } from '../bridge/page-lifecycle/bridge-app-resumed'
import { BRIDGE_CONNECTOR_RETURN_CLAIM_NOTIFY } from '../bridge/page-lifecycle/bridge-connector-return'
import { BRIDGE_CHAT_DISMISS_ZONE_NOTIFY } from '../bridge/page-geometry/bridge-chat-dismiss-zone'
import type { ConnectorLinkSource } from '../../../../src/shared/connectors/connector-return-link-url'
import { announceThreadPutAside } from '../../agents/threads/put-aside-notices'
import { botCleanupWarning } from '../../bots/bot-cleanup-warning'
import { BRIDGE_BOT_CHATS_LEFT_NOTIFY } from '../bridge/page-lifecycle/bridge-bot-chats-left'
import { BRIDGE_THREAD_PUT_ASIDE_NOTIFY } from '../bridge/page-lifecycle/bridge-thread-put-aside'
import { BRIDGE_PAGE_PAINTED } from '../bridge/page-lifecycle/bridge-page-painted'
import { BRIDGE_ROUTE_PARAM_CLEAR } from '../bridge/page-lifecycle/bridge-route-update'
import { BRIDGE_TERMINAL_KEY_RAIL_CLAIM_NOTIFY } from '../bridge/native-capabilities/bridge-terminal-key'
import type { BridgeHostOptions } from '../host-bridge/bridge-host-contract'
import { pageMayWriteStorageKey } from '../page-storage/page-storage-keys'

type NotifyMessage = Extract<BridgeClientMessage, { type: 'notify' }>

// One-way frames owe no reply; catch downstream throws before they escape native dispatch and report once per session.
export function createBridgeNotifyForwarder(args: {
  options: BridgeHostOptions
  granted: readonly string[]
  initSent: () => boolean
  route: () => BridgeInitRoute | null
  onBackClaim: (claimed: boolean) => void
  onTerminalKeyRailClaim: (
    claimed: boolean,
    inputOwner?: string,
    toolbar?: BridgeTerminalToolbar
  ) => void
  onConnectorReturnClaim: (sources: readonly ConnectorLinkSource[], reassert: boolean) => void
}): (message: NotifyMessage) => void {
  const { options, granted } = args
  const { client, host } = options
  let failureReported = false

  function act(message: NotifyMessage): void {
    if (message.name === BRIDGE_FAULT_GRANT) {
      options.onPageFault(message.error, {
        ...(message.stack === undefined ? {} : { stack: message.stack }),
        ...(message.componentStack === undefined ? {} : { componentStack: message.componentStack }),
        ...(message.contained ? { contained: message.contained } : {})
      })
      return
    }
    if (message.name === BRIDGE_PAGE_PAINTED) {
      options.onPagePainted()
      return
    }
    if (message.name === BRIDGE_PAGE_LOCATION) {
      options.onPageLocation(message.href, message.trail)
      return
    }
    if (message.name === BRIDGE_SWAP_SAFE_NOTIFY) {
      options.onPageSwapSafe?.(message.safe, message.round)
      return
    }
    if (message.name === BRIDGE_BACK_CLAIM_NOTIFY) {
      // Forward Back claims to the screen that owns the native key; this host serves only its document.
      args.onBackClaim(message.claimed)
      return
    }
    if (message.name === BRIDGE_TERMINAL_KEY_RAIL_CLAIM_NOTIFY) {
      args.onTerminalKeyRailClaim(message.claimed, message.inputOwner, message.toolbar)
      return
    }
    if (message.name === BRIDGE_CONNECTOR_RETURN_CLAIM_NOTIFY) {
      args.onConnectorReturnClaim(message.sources, message.reassert === true)
      return
    }
    if (message.name === BRIDGE_CHAT_DISMISS_ZONE_NOTIFY) {
      options.onChatDismissZone?.(message.zone)
      return
    }
    if (message.name === BRIDGE_THREAD_PUT_ASIDE_NOTIFY) {
      if (host) {
        announceThreadPutAside({ ...message.thread, hostId: host.id })
      }
      return
    }
    if (message.name === BRIDGE_BOT_CHATS_LEFT_NOTIFY) {
      const { hostId, message: line } = message.left
      botCleanupWarning.remember(host?.id ?? hostId, { kind: 'chats', message: line })
      return
    }
    if (message.name === 'foreground') {
      if (message.reason === undefined) {
        client.notifyForeground()
      } else {
        client.notifyForeground(message.reason)
      }
      return
    }
    if (message.name === 'navigate') {
      if (acceptsWorkspacePeerHref(message.href, true)) {
        options.onNavigate(message.href, message.replace === true)
      }
      return
    }
    if (message.name === BRIDGE_NAVIGATE_BACK_NOTIFY) {
      // Report native Back refusal locally; no reply can tell the page its button did nothing.
      const outcome = options.onNavigateBack()
      if (outcome !== 'popped') {
        options.onDiagnostic?.({ kind: 'navigate-back-refused', why: outcome })
      }
      return
    }
    if (message.name === BRIDGE_EXTERNAL_LINK_GRANT) {
      // Pass the same normalized URL the envelope checked to the device handler; raw spelling could otherwise differ from the parsed target. Both use the same rule, so null is unreachable.
      const target = readBridgeExternalLinkUrl(message.url, BRIDGE_MAX_EXTERNAL_LINK_CHARS)
      if (target !== null) {
        options.onExternalLink(target)
      }
      return
    }
    if (message.name === 'storage') {
      // Check this session’s handed-over keys, not just the envelope’s key shape; valid orca:pins keys may name another host.
      // Enforce storageOversize here too: older pages ignore it and could overwrite retained device state.
      const held = options.readStorage()
      if (
        !pageMayWriteStorageKey(
          message.key,
          host?.id ?? '',
          args.route(),
          held,
          options.ownsHostArea === true
        )
      ) {
        options.onDiagnostic?.({ kind: 'storage-refused', key: message.key })
        return
      }
      options.onStorageWrite(message.key, message.value)
      return
    }
    if (message.name === BRIDGE_LIVENESS_PROBE_NOTIFY) {
      client.probeLivenessNow?.()
      return
    }
    if (message.name === BRIDGE_HAPTICS_NOTIFY) {
      // Haptics are one-way so each row tap avoids spending a request slot.
      options.onHaptic(message.kind)
      return
    }
    if (message.name === BRIDGE_ROUTE_PARAM_CLEAR) {
      // The native route holder compares before clearing a consumed param; this host only forwards key/value.
      options.onRouteParamClear(message.param, message.value)
      return
    }
    client.updateTerminalSubscriptionViewport(message.terminal, {
      cols: message.cols,
      rows: message.rows
    })
  }

  return (message) => {
    const refusal = bridgeNotifyRefusal({
      name: message.name,
      initSent: args.initSent(),
      granted
    })
    if (refusal !== null) {
      options.onDiagnostic?.({ kind: 'notify-refused', name: message.name, why: refusal })
      return
    }
    try {
      act(message)
    } catch (error) {
      if (failureReported) {
        return
      }
      failureReported = true
      options.onDiagnostic?.({ kind: 'notify-failed', error })
    }
  }
}
