import {
  PLUGIN_INSTALL_FAILED_CODE,
  PluginCliError
} from '../../../shared/plugins/approval/plugin-cli-approval'
import {
  installedCatalogSource,
  isSameCatalogSource,
  type CatalogSource
} from '../../../shared/plugins/catalog/plugin-installed-catalog'
import type { PluginMarketplaceSourceState } from '../catalog/plugin-marketplace-projection'
import { installedCatalogMissingError } from '../installation/plugin-catalog-install-guard'

const PLUGIN_CATALOG_REGISTERED_TWICE = 'plugin_catalog_registered_twice'

/** Orca's own and team-managed catalogs refuse `catalog rm`. */
function isProtected(state: PluginMarketplaceSourceState): boolean {
  return state.official || state.managed === true
}

function recoverySteps(pluginKey: string, spellings: PluginMarketplaceSourceState[]): string[] {
  const keep = spellings.find(isProtected) ?? spellings[0]
  const extra = spellings.filter((state) => state !== keep)
  if (extra.some(isProtected)) {
    return [
      'More than one of these catalogs is managed by Orca or your team and cannot be removed.',
      `Reinstall from one of them: \`orca plugin uninstall ${pluginKey}\`, then \`orca plugin install ${pluginKey} --catalog ${keep.id}\`.`
    ]
  }
  return [
    ...extra.map(
      (state) =>
        `Remove the extra spelling ${state.source.url}: \`orca plugin catalog rm ${state.id}\`.`
    ),
    'Then run the command again.'
  ]
}

/** Refusal when an install's catalog is on this host only under several other spellings, so
 *  neither an update nor `--all`'s "catalog removed" pin may pick one; null otherwise. */
export function catalogRegisteredTwiceError(
  pluginKey: string,
  installed: CatalogSource,
  sources: readonly PluginMarketplaceSourceState[]
): PluginCliError | null {
  const spellings = sources.filter(({ source }) => isSameCatalogSource(source, installed))
  if (spellings.length === 0 || installedCatalogSource(installed, sources)) {
    return null
  }
  return new PluginCliError(
    PLUGIN_INSTALL_FAILED_CODE,
    `${installedCatalogMissingError(pluginKey, installed, sources)}.`,
    {
      pluginKey,
      catalog: installed.url,
      catalogs: spellings.map((state) => ({
        id: state.id,
        url: state.source.url,
        protected: isProtected(state)
      })),
      reason: PLUGIN_CATALOG_REGISTERED_TWICE,
      nextSteps: recoverySteps(pluginKey, spellings)
    }
  )
}
