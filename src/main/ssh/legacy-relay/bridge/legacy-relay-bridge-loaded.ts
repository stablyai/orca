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

export function installLegacyRelayBridgeHost(
  host: LegacyRelayBridgeRegistry.LegacyRelayBridgeHost | null
): void {
  installedHost = host
  loaded?.installLegacyRelayBridge(host)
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
  }
  return registry
}

/** A connect loads the bridge only for a host with relay terminals; an unloaded one holds no panes. */
export async function startLegacyRelayBridge(targetId: string): Promise<void> {
  if (!loaded && listedLeasesByRelayId(installedHost?.leases(targetId) ?? []).size === 0) {
    return
  }
  await (await loadLegacyRelayBridge()).startLegacyRelayBridge(targetId)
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
