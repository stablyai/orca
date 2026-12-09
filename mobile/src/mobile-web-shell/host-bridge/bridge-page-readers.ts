import type { BridgeSessionBack } from './bridge-host-back'
import { parseMobileSessionAccessTarget } from '../../session/mobile-session-item-target'
import type { BridgeClientMessage } from '../bridge/protocol/bridge-envelope'
import type { BridgeInitRoute } from '../bridge/protocol/bridge-init-route'
import { BRIDGE_APP_INACTIVE_FRAME } from '../bridge/page-lifecycle/bridge-app-inactive'
import type { BridgeAppFrame } from '../bridge/page-lifecycle/bridge-app-resumed'

const GROUP_ROUTE_PATHNAME = /^\/h\/[^/]+\/group\/[^/]+\/?$/

function isRelayedGroupRoute(route: BridgeInitRoute): boolean {
  return GROUP_ROUTE_PATHNAME.test(route.pathname) && Boolean(route.params?.executionHost)
}

/** Document capabilities survive connection rebuilds, but never a different document's ready. */
export class BridgePageReaders {
  storageKeys: readonly string[] | null
  connectionPathFrames: boolean
  appInactiveFrames: boolean
  appResumedFrames: boolean
  connectorReturnFrames: boolean
  livenessAckFrames: boolean
  private itemLinks: boolean | undefined
  private relayedGroups: boolean | undefined

  constructor(
    previous: BridgeSessionBack | undefined,
    established: boolean,
    private readonly refuse: (issue: string) => void
  ) {
    this.storageKeys = previous?.storageKeys ?? null
    this.connectionPathFrames = previous?.connectionPathFrames === true
    this.appInactiveFrames = previous?.appInactiveFrames === true
    this.appResumedFrames = previous?.appResumedFrames === true
    this.connectorReturnFrames = previous?.connectorReturnFrames === true
    this.livenessAckFrames = established && previous?.livenessAckFrames === true
    this.itemLinks = established ? previous?.botItemLinks === true : undefined
    this.relayedGroups = established ? previous?.relayedGroupRooms === true : undefined
  }

  ready(message: Extract<BridgeClientMessage, { type: 'ready' }>): void {
    this.storageKeys = message.storageKeys ?? null
    this.connectionPathFrames = message.connectionPathFrames === true
    this.appInactiveFrames = message.appInactiveFrames === true
    this.appResumedFrames = message.appResumedFrames === true
    this.connectorReturnFrames = message.connectorReturnFrames === true
    this.livenessAckFrames = message.livenessAckFrames === true
    this.itemLinks = message.botItemLinks === true
    this.relayedGroups = message.relayedGroupRooms === true
  }

  reads(frame: BridgeAppFrame['type']): boolean {
    return frame === BRIDGE_APP_INACTIVE_FRAME ? this.appInactiveFrames : this.appResumedFrames
  }

  accepts(route: BridgeInitRoute): boolean {
    if (isRelayedGroupRoute(route)) {
      if (this.relayedGroups === undefined) {
        return false
      }
      if (!this.relayedGroups) {
        this.refuse('relayed-group-rooms-unsupported')
        return false
      }
    }
    // An access request's review is safe on any page: one that can't open it lands on the chat.
    if (!route.params?.botItem || parseMobileSessionAccessTarget(route.params.botItem)) {
      return true
    }
    if (this.itemLinks === undefined) {
      return false
    }
    if (!this.itemLinks) {
      this.refuse('bot-item-links-unsupported')
    }
    return this.itemLinks
  }

  retained(): Partial<BridgeSessionBack> {
    return {
      ...(this.storageKeys === null ? {} : { storageKeys: this.storageKeys }),
      ...(this.connectionPathFrames ? { connectionPathFrames: true as const } : {}),
      ...(this.appInactiveFrames ? { appInactiveFrames: true as const } : {}),
      ...(this.appResumedFrames ? { appResumedFrames: true as const } : {}),
      ...(this.connectorReturnFrames ? { connectorReturnFrames: true as const } : {}),
      ...(this.livenessAckFrames ? { livenessAckFrames: true as const } : {}),
      ...(this.itemLinks ? { botItemLinks: true as const } : {}),
      ...(this.relayedGroups ? { relayedGroupRooms: true as const } : {})
    }
  }
}
