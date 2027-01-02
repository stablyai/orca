import type { Store } from '../../../../persistence/loading-store/store'
import type { PluginConsentRequest } from '#shared/plugins/approval/plugin-consent-request'
import type { PluginHostListEntry } from '#shared/plugins/plugin-list-entry'
import type { PluginService } from '../../../../plugins/plugin-service'
import type { PluginCliCatalogs } from '../../../../plugins/cli/plugin-cli-catalog-candidates'
import type { PluginViewDesktop } from '../../../../plugins/view/plugin-view-desktop'

export type PluginRuntimeLoaderOptions = {
  activatedAtRuntime?: boolean
}

export type PluginSystemToggleForRpc = {
  flushPluginSettings?: () => Promise<void>
  getEnabled: () => boolean
  /** Prior enabled state captured before any in-flight cold enable flipped the setting. */
  getColdEnablePriorEnabled?: () => boolean
  /** True while a cold enable is still initializing or awaiting its first discovery settlement. */
  isColdEnablePending?: () => boolean
  setEnabled: (enabled: boolean) => void
  getRevision: () => number
}

export type PluginServiceRpcWrites = {
  applyConsent: (request: PluginConsentRequest) => Promise<void>
  applyEnablement: (pluginKey: string, enabled: boolean) => Promise<void>
  setDevPluginPaths?: (paths: string[]) => void
  setPluginSystemEnabled?: (enabled: boolean) => void
  openFrameDevTools?: (pluginKey: string) => number | Promise<number>
}

export type PluginCliCatalogsSource = PluginCliCatalogs | (() => Promise<PluginCliCatalogs>)

/** What install, update, uninstall and catalog RPCs need beyond the plugin service. */
export type PluginInstallRpcServices = {
  pluginService: PluginService
  catalogs: PluginCliCatalogsSource
  applyConsent: (request: PluginConsentRequest) => Promise<void>
  store: Pick<Store, 'getSettings' | 'updateSettings'>
  afterUninstall?: (pluginKey: string) => Promise<void>
}

type PluginViewRpcSource = PluginViewDesktop | (() => Promise<PluginViewDesktop>)

let pluginServiceForRpc: PluginService | null = null
let pluginServiceWritesForRpc: PluginServiceRpcWrites | null = null
let installServicesForRpc: PluginInstallRpcServices | null = null
let pluginViewSourceForRpc: PluginViewRpcSource | null = null
let pluginViewPromiseForRpc: Promise<PluginViewDesktop> | null = null
let pluginRuntimeLoaderForRpc: ((options?: PluginRuntimeLoaderOptions) => Promise<void>) | null =
  null
let pluginSystemToggleForRpc: PluginSystemToggleForRpc | null = null
let idlePluginListForRpc: (() => Promise<PluginHostListEntry[] | null>) | null = null

export function setPluginRuntimeLoaderForRpc(
  loader: ((options?: PluginRuntimeLoaderOptions) => Promise<void>) | null
): void {
  pluginRuntimeLoaderForRpc = loader
}

export async function ensurePluginRuntimeForRpc(
  options?: PluginRuntimeLoaderOptions
): Promise<void> {
  if (!pluginServiceForRpc && pluginRuntimeLoaderForRpc) {
    await pluginRuntimeLoaderForRpc(options)
  }
}

export function setPluginSystemToggleForRpc(toggle: PluginSystemToggleForRpc | null): void {
  pluginSystemToggleForRpc = toggle
}

export function getPluginSystemToggleForRpc(): PluginSystemToggleForRpc | null {
  return pluginSystemToggleForRpc
}

export function setIdlePluginListForRpc(
  provider: (() => Promise<PluginHostListEntry[] | null>) | null
): void {
  idlePluginListForRpc = provider
}

export async function listIdlePluginsForRpc(): Promise<PluginHostListEntry[] | null> {
  if (pluginServiceForRpc || !idlePluginListForRpc) {
    return null
  }
  return idlePluginListForRpc()
}

export function setPluginServiceForRpc(
  service: PluginService | null,
  writes?: PluginServiceRpcWrites
): void {
  pluginServiceForRpc = service
  pluginServiceWritesForRpc = writes ?? null
}

/** A runtime caller's panel sessions belong to its socket, so a sibling socket of one device keeps its own. */
export const runtimePanelOwner = (connectionId: string): string => `runtime:${connectionId}`

/** A socket that closed takes its panel sessions with it, even with no request of its still open. */
export function revokeRuntimePanelOwner(connectionId: string): void {
  pluginServiceForRpc?.panels.revokeOwner(runtimePanelOwner(connectionId))
}

export function getPluginServiceForRpc(): PluginService | null {
  return pluginServiceForRpc
}

export function getPluginServiceWritesForRpc(): PluginServiceRpcWrites | null {
  return pluginServiceWritesForRpc
}

export function setPluginInstallServicesForRpc(services: PluginInstallRpcServices | null): void {
  installServicesForRpc = services
}

export function getPluginInstallServicesForRpc(): PluginInstallRpcServices | null {
  return installServicesForRpc
}

export function setPluginViewForRpc(view: PluginViewRpcSource | null): void {
  pluginViewSourceForRpc = view
  pluginViewPromiseForRpc = null
}

export async function resolvePluginViewForRpc(): Promise<PluginViewDesktop | null> {
  if (!pluginViewSourceForRpc && pluginRuntimeLoaderForRpc) {
    await ensurePluginRuntimeForRpc()
  }
  const source = pluginViewSourceForRpc
  if (!source) {
    return null
  }
  if (typeof source !== 'function') {
    return source
  }
  if (!pluginViewPromiseForRpc) {
    const loading = source().catch((error) => {
      if (pluginViewPromiseForRpc === loading) {
        pluginViewPromiseForRpc = null
      }
      throw error
    })
    pluginViewPromiseForRpc = loading
  }
  return pluginViewPromiseForRpc
}
