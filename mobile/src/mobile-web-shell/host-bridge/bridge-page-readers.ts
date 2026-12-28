import { LOCAL_EXECUTION_HOST_ID } from '../../../../src/shared/execution-host/execution-host'
import type { BridgeHostRoute } from './bridge-host-route'
import { pageStorageForReader, type PageStorageForInit } from '../page-storage/page-storage-keys'
import type { BridgeSessionBack } from './bridge-host-back'
import { parseMobileSessionAccessTarget } from '../../session/mobile-session-item-target'
import type { BridgeClientMessage } from '../bridge/protocol/bridge-envelope'
import type { BridgeInitRoute } from '../bridge/protocol/bridge-init-route'
import { BRIDGE_APP_INACTIVE_FRAME } from '../bridge/page-lifecycle/bridge-app-inactive'
import type { BridgeAppFrame } from '../bridge/page-lifecycle/bridge-app-resumed'
import { acceptsWorkspacePeerRoute } from '../bridge/page-lifecycle/workspace-peer-route-support'

const GROUP_ROUTE_PATHNAME = /^\/h\/[^/]+\/group\/[^/]+\/?$/

function isRelayedGroupRoute(route: BridgeInitRoute): boolean {
  const executionHost = route.params?.executionHost
  return (
    GROUP_ROUTE_PATHNAME.test(route.pathname) &&
    Boolean(executionHost) &&
    executionHost !== LOCAL_EXECUTION_HOST_ID
  )
}

/** Document capabilities survive connection rebuilds, but never a different document's ready. */
export class BridgePageReaders {
  storageKeys: readonly string[] | null
  private storageWriteId: number
  connectionPathFrames: boolean
  appInactiveFrames: boolean
  appResumedFrames: boolean
  connectorReturnFrames: boolean
  directPairingRuntimeIds: boolean
  private itemLinks: boolean | undefined
  private relayedGroups: boolean | undefined
  private workspacePeers: boolean | undefined

  constructor(
    previous: BridgeSessionBack | undefined,
    established: boolean,
    private readonly refuse: (issue: string) => void
  ) {
    this.storageKeys = previous?.storageKeys ?? null
    this.storageWriteId = previous?.storageWriteId ?? 0
    this.connectionPathFrames = previous?.connectionPathFrames === true
    this.appInactiveFrames = previous?.appInactiveFrames === true
    this.appResumedFrames = previous?.appResumedFrames === true
    this.connectorReturnFrames = previous?.connectorReturnFrames === true
    this.directPairingRuntimeIds = established && previous?.directPairingRuntimeIds === true
    this.itemLinks = established ? previous?.botItemLinks === true : undefined
    this.relayedGroups = established ? previous?.relayedGroupRooms === true : undefined
    this.workspacePeers = established ? previous?.workspacePeerRoutes === true : undefined
  }

  ready(message: Extract<BridgeClientMessage, { type: 'ready' }>): void {
    this.storageKeys = message.storageKeys ?? null
    this.connectionPathFrames = message.connectionPathFrames === true
    this.appInactiveFrames = message.appInactiveFrames === true
    this.appResumedFrames = message.appResumedFrames === true
    this.connectorReturnFrames = message.connectorReturnFrames === true
    this.directPairingRuntimeIds = message.directPairingRuntimeIds === true
    this.itemLinks = message.botItemLinks === true
    this.relayedGroups = message.relayedGroupRooms === true
    this.workspacePeers = message.workspacePeerRoutes === true
  }

  // Record delivery before the write can publish a refresh. Refusals also settle optimistic values.
  noteStorageWrite(message: Extract<BridgeClientMessage, { type: 'notify' }>): void {
    if (message.name === 'storage' && message.writeId !== undefined) {
      this.storageWriteId = message.writeId
    }
  }

  storageForInit(
    held: PageStorageForInit,
    refresh: boolean
  ): PageStorageForInit & { storageWriteId?: number } {
    return {
      ...pageStorageForReader(held, this.storageKeys),
      // Zero distinguishes a refresh sent before the first write from an older shell.
      ...(refresh || this.storageWriteId ? { storageWriteId: this.storageWriteId } : {})
    }
  }

  reads(frame: BridgeAppFrame['type']): boolean {
    return frame === BRIDGE_APP_INACTIVE_FRAME ? this.appInactiveFrames : this.appResumedFrames
  }

  acceptsPeer(route: BridgeInitRoute): boolean {
    return acceptsWorkspacePeerRoute(route.params ?? {}, this.workspacePeers === true)
  }

  forInit(
    routes: BridgeHostRoute,
    clear: (key: 'open', value: string) => void
  ): BridgeInitRoute | null {
    const held = routes.current()
    if (!held) {
      return null
    }
    const route = this.forPage(held, clear)
    if (route !== held) {
      routes.publish(route, false)
    }
    return this.accepts(route) ? route : null
  }

  // Reject a one-shot target without replacing the host document that received it.
  forPage(route: BridgeInitRoute, clear: (key: 'open', value: string) => void): BridgeInitRoute {
    const { open, ...params } = route.params ?? {}
    if (
      !open ||
      this.workspacePeers === undefined ||
      acceptsWorkspacePeerRoute({ open }, this.workspacePeers)
    ) {
      return route
    }
    clear('open', open)
    this.refuse(
      acceptsWorkspacePeerRoute({ open }, true)
        ? 'workspace-peer-open-unsupported'
        : 'ambiguous-workspace-peer-route'
    )
    return { ...route, params }
  }

  accepts(route: BridgeInitRoute): boolean {
    if (!this.acceptsPeer(route)) {
      if (this.workspacePeers !== undefined) {
        this.refuse('workspace-peer-routes-unsupported')
      }
      return false
    }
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
      ...(this.storageWriteId ? { storageWriteId: this.storageWriteId } : {}),
      ...(this.connectionPathFrames ? { connectionPathFrames: true as const } : {}),
      ...(this.appInactiveFrames ? { appInactiveFrames: true as const } : {}),
      ...(this.appResumedFrames ? { appResumedFrames: true as const } : {}),
      ...(this.connectorReturnFrames ? { connectorReturnFrames: true as const } : {}),
      ...(this.directPairingRuntimeIds ? { directPairingRuntimeIds: true as const } : {}),
      ...(this.itemLinks ? { botItemLinks: true as const } : {}),
      ...(this.relayedGroups ? { relayedGroupRooms: true as const } : {}),
      ...(this.workspacePeers ? { workspacePeerRoutes: true as const } : {})
    }
  }
}
