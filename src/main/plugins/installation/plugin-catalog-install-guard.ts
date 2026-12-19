import type { PluginInstallSource } from '../../../shared/plugins/installation/plugin-install-lockfile'
import {
  installedCatalogSource,
  isSameCatalogSource,
  type CatalogSource
} from '../../../shared/plugins/catalog/plugin-installed-catalog'

export type RegisteredCatalogs = readonly { source: CatalogSource }[]

/**
 * Refusal when an install would move a catalog install to another source. `catalog` is the
 * incoming install's catalog, or null for a direct Git URL or local folder; `registered` is
 * every configured catalog, so a respelling passes only when it is the install's own catalog.
 */
export function pluginCatalogTakeoverError(
  pluginKey: string,
  installed: PluginInstallSource | undefined,
  catalog: CatalogSource | null,
  registered: RegisteredCatalogs
): string | null {
  // Why: the lock source decides where auto-update looks, so a takeover would silently stop updates.
  if (installed?.kind !== 'marketplace') {
    return null
  }
  const from = installed.marketplace
  const own = installedCatalogSource(from, registered)?.source
  if (catalog && own?.url === catalog.url && own.ref === catalog.ref) {
    return null
  }
  if (catalog && isSameCatalogSource(from, catalog)) {
    return registeredTwiceError(pluginKey, from.url)
  }
  const target = catalog ? 'another catalog' : 'a Git URL or local folder'
  return `${pluginKey} is installed from ${from.url}; remove it first to install it from ${target}`
}

/** Why an install has no catalog to update from: none, or its repository under several spellings. */
export function installedCatalogMissingError(
  pluginKey: string,
  installed: CatalogSource,
  registered: RegisteredCatalogs
): string {
  return registered.some(({ source }) => isSameCatalogSource(source, installed))
    ? registeredTwiceError(pluginKey, installed.url)
    : `plugin ${pluginKey} updates from a catalog that is not on this Quibo host`
}

function registeredTwiceError(pluginKey: string, url: string): string {
  return `${pluginKey} is installed from ${url}, which is registered under more than one spelling; remove the extra catalog first`
}
