import { createContext } from 'react'
import type { BotTerminalReference } from '../../../../../src/shared/bots/bot-terminal-references'
import type { ExecutionHostId } from '../../../../../src/shared/execution-host/execution-host'

/** Host context of the Bot Chat, Bot Item, or workspace screen where a `terminal:` link was tapped. */
export type MobileTerminalLinkOrigin = {
  hostId: string
  executionHost?: ExecutionHostId
}

export const MarkdownTerminalLinkOriginContext = createContext<MobileTerminalLinkOrigin | null>(
  null
)

export type PendingMobileTerminalLink = {
  id: number
  reference: BotTerminalReference
  origin: MobileTerminalLinkOrigin | null
}

export type MobileTerminalLinkBridgeForwarder = (
  reference: BotTerminalReference,
  origin: MobileTerminalLinkOrigin | null
) => void

let nextId = 0
let pending: PendingMobileTerminalLink | null = null
let bridgeForwarder: MobileTerminalLinkBridgeForwarder | null = null
const listeners = new Set<() => void>()

function emit(): void {
  for (const listener of listeners) {
    listener()
  }
}

/** Installs a WebView-to-native forwarder on page builds; null restores the native store path. */
export function publishMobileTerminalLinkBridge(
  forwarder: MobileTerminalLinkBridgeForwarder | null
): void {
  bridgeForwarder = forwarder
}

export function requestMobileTerminalLink(
  reference: BotTerminalReference,
  origin: MobileTerminalLinkOrigin | null
): void {
  if (bridgeForwarder) {
    bridgeForwarder(reference, origin)
    return
  }
  pending = { id: ++nextId, reference, origin }
  emit()
}

export function clearPendingMobileTerminalLink(id: number): void {
  if (pending?.id !== id) {
    return
  }
  pending = null
  emit()
}

export function readPendingMobileTerminalLink(): PendingMobileTerminalLink | null {
  return pending
}

export function subscribePendingMobileTerminalLink(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
