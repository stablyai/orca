import type { NetworkProxySettings } from '#shared/network/network-proxy'
import type { ManagedBrowserProfileOwner } from '#shared/browser/profiles/browser-profile-scope'

// Tunnel hosts share this source without importing Electron into the plain-Node runtime.
let resolveNetworkProxySettings: (() => NetworkProxySettings) | null = null
let resolveProjectProxySettings:
  | ((owner: ManagedBrowserProfileOwner) => Promise<NetworkProxySettings | null>)
  | null = null

export function setNetworkProxySettingsSource(resolver: (() => NetworkProxySettings) | null): void {
  resolveNetworkProxySettings = resolver
}

export function setProjectProxySettingsSource(
  resolver: ((owner: ManagedBrowserProfileOwner) => Promise<NetworkProxySettings | null>) | null
): void {
  resolveProjectProxySettings = resolver
}

export function readNetworkProxySettings(): NetworkProxySettings | null {
  return resolveNetworkProxySettings?.() ?? null
}

/** Proxy configured for the project that owns a browser profile, if any. */
export async function readProjectProxySettings(
  owner: ManagedBrowserProfileOwner | undefined
): Promise<NetworkProxySettings | null> {
  if (!owner || !resolveProjectProxySettings) {
    return null
  }
  return resolveProjectProxySettings(owner)
}
