import type { Store } from '../../../persistence/loading-store/store'

type GrantStore = Pick<Store, 'getSettings' | 'updateSettings'>

export function grantedHosts(store: GrantStore, pluginId: string): readonly string[] {
  const hosts = store.getSettings().pluginExternalHostGrants?.[pluginId]
  return Array.isArray(hosts) ? hosts : []
}

export function rememberHost(store: GrantStore, pluginId: string, host: string): boolean {
  if (grantedHosts(store, pluginId).includes(host)) {
    return false
  }
  const grants = { ...store.getSettings().pluginExternalHostGrants }
  grants[pluginId] = [...new Set([...grantedHosts(store, pluginId), host])]
  store.updateSettings({ pluginExternalHostGrants: grants })
  return true
}
