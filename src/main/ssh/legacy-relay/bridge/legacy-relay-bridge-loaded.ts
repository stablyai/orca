/**
 * Boot seam for the legacy relay bridge: the registry loads only when a host connects or a bridged
 * pane is used, and gets the installed host as it does. COMPAT(legacy-relay-bridge): revisit 2027-01-15.
 */
import { parseAppSshPtyId } from '../../../../shared/remote-runtime/ssh/ssh-pty-id'
import { listedAppPtyIds, listedLeasesByRelayId } from './legacy-relay-bridge-leases'
import type * as LegacyRelayBridgeRegistry from './legacy-relay-bridge-registry'

type LoadedLegacyRelayBridge = Pick<
  typeof LegacyRelayBridgeRegistry,
  | 'installLegacyRelayBridge'
  | 'startLegacyRelayBridge'
  | 'legacyRelayBridgedPanes'
  | 'writeLegacyRelayPane'
  | 'resizeLegacyRelayPane'
  | 'setLegacyRelayOutputPaused'
  | 'detachLegacyRelayPane'
  | 'stopLegacyRelayBridge'
  | 'forgetLegacyRelayTarget'
>

let installedHost: LegacyRelayBridgeRegistry.LegacyRelayBridgeHost | null = null
let loaded: LoadedLegacyRelayBridge | null = null
/** Pauses a hidden pane asked for before the registry loaded; replayed once it can hold output. */
const pendingOutputPauses = new Map<string, boolean>()
/** Starts awaiting the first import; a stop or forget meanwhile cancels its start. */
const pendingStarts = new Map<string, symbol>()
/** Targets whose current transport has already begun a bridge census refresh (#71865). */
const startedBridges = new Set<string>()

export function installLegacyRelayBridgeHost(
  host: LegacyRelayBridgeRegistry.LegacyRelayBridgeHost | null
): void {
  installedHost = host
  startedBridges.clear()
  if (loaded) {
    loaded.installLegacyRelayBridge(host)
    applyPendingOutputPauses(loaded)
  }
}

function applyPendingOutputPauses(registry: LoadedLegacyRelayBridge): void {
  if (!installedHost) {
    return
  }
  for (const [ptyId, replayNeeded] of pendingOutputPauses) {
    registry.setLegacyRelayOutputPaused(ptyId, true, replayNeeded)
  }
  pendingOutputPauses.clear()
}

/** Null until first use; an unloaded bridge runs no bridges and holds no panes. */
export function loadedLegacyRelayBridge(): LoadedLegacyRelayBridge | null {
  return loaded
}

export async function loadLegacyRelayBridge(): Promise<typeof LegacyRelayBridgeRegistry> {
  const registry = await import('./legacy-relay-bridge-registry')
  if (!loaded) {
    loaded = registry
    if (installedHost) {
      registry.installLegacyRelayBridge(installedHost)
    }
    applyPendingOutputPauses(registry)
  }
  return registry
}

/** True while the host still owns live relay terminals or pending stops that require the bridge. */
export function hasLegacyRelayBridgedLeases(targetId: string): boolean {
  return listedLeasesByRelayId(installedHost?.leases(targetId) ?? []).size > 0
}

/** True while a bridge has already started its census on this target's current transport. */
export function isLegacyRelayBridgeRunning(targetId: string): boolean {
  return startedBridges.has(targetId)
}

/** A connect loads the bridge only for a host with relay terminals; an unloaded one holds no panes. */
export async function startLegacyRelayBridge(targetId: string): Promise<void> {
  if (loaded) {
    if (hasLegacyRelayBridgedLeases(targetId)) {
      startedBridges.add(targetId)
    }
    await loaded.startLegacyRelayBridge(targetId)
    return
  }
  if (!hasLegacyRelayBridgedLeases(targetId)) {
    return
  }
  const start = Symbol(targetId)
  pendingStarts.set(targetId, start)
  const registry = await loadLegacyRelayBridge()
  // A disconnect during the import already hung up; bridging now would show its panes unreachable.
  if (pendingStarts.get(targetId) !== start) {
    return
  }
  pendingStarts.delete(targetId)
  startedBridges.add(targetId)
  await registry.startLegacyRelayBridge(targetId)
}

export function stopLegacyRelayBridge(targetId: string): void {
  pendingStarts.delete(targetId)
  startedBridges.delete(targetId)
  loaded?.stopLegacyRelayBridge(targetId)
}

export function forgetLegacyRelayTarget(targetId: string): void {
  pendingStarts.delete(targetId)
  startedBridges.delete(targetId)
  loaded?.forgetLegacyRelayTarget(targetId)
}

/** Hidden panes pause before the first attach's import resolves; that pause must survive it. */
export function setLegacyRelayOutputPaused(
  ptyId: string,
  paused: boolean,
  replayNeeded = false
): void {
  if (loaded && installedHost) {
    loaded.setLegacyRelayOutputPaused(ptyId, paused, replayNeeded)
  } else if (paused) {
    pendingOutputPauses.set(ptyId, (pendingOutputPauses.get(ptyId) ?? false) || replayNeeded)
  } else {
    // Unpausing a pane the registry never held is a no-op there too.
    pendingOutputPauses.delete(ptyId)
  }
}

/** Only the bridge stops PTYs it serves or owes a stop; persisted leases answer before it loads. */
export function isLegacyRelayBridgedPty(ptyId: string): boolean {
  const targetId = parseAppSshPtyId(ptyId)?.connectionId
  return Boolean(
    targetId &&
    installedHost &&
    listedAppPtyIds(targetId, installedHost.leases(targetId)).has(ptyId)
  )
}
