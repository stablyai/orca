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

type Recovery = {
  /** Prose only: a bare command would run on whatever host the reader's shell reaches. */
  nextSteps: string[]
  /** `orca` arguments the CLI repeats with the selector that reached this host. */
  recoveryCommands: string[][]
}

function names(spellings: readonly PluginMarketplaceSourceState[]): string {
  return spellings.map((state) => `${state.id} (${state.source.url})`).join(', ')
}

/** One plan that can run here: remove spellings when one listing catalog can stay, else reinstall
 *  from a listing catalog (the lock then names that exact URL), else what only the team can change. */
function recovery(
  pluginKey: string,
  spellings: readonly PluginMarketplaceSourceState[],
  listing: ReadonlySet<string>,
  required: boolean
): Recovery {
  const locked = spellings.filter(isProtected)
  const lists = (state: PluginMarketplaceSourceState): boolean => listing.has(state.id)
  const keep =
    locked.length === 0
      ? (spellings.find(lists) ?? spellings[0])
      : locked.length === 1
        ? locked[0]
        : undefined
  const removable = spellings.filter((state) => state !== keep)
  if (keep && (lists(keep) || !spellings.some(lists))) {
    return {
      nextSteps: [
        lists(keep)
          ? `On this Orca host, keep catalog ${names([keep])}, which lists ${pluginKey}, and remove ${names(removable)}. Then update ${pluginKey} again.`
          : `No spelling of this catalog lists ${pluginKey} now. On this Orca host, remove ${names(removable)}; ${pluginKey} then stays on its installed version.`
      ],
      recoveryCommands: [
        ...removable.map((state) => ['plugin', 'catalog', 'rm', state.id]),
        ...(lists(keep) ? [['plugin', 'update', pluginKey]] : [])
      ]
    }
  }
  const lockedNote = `${names(locked)} ${locked.length === 1 ? 'is' : 'are'} managed by Orca or your team and cannot be removed${locked.length === 1 ? ', and does not list it' : ''}.`
  const source = spellings.find(lists)
  if (source && !required) {
    return {
      nextSteps: [
        lockedNote,
        `On this Orca host, uninstall ${pluginKey}, then install it from ${names([source])}. The install asks for approval again.`
      ],
      recoveryCommands: [
        ['plugin', 'uninstall', pluginKey],
        ['plugin', 'install', pluginKey, '--catalog', source.id]
      ]
    }
  }
  const managed = locked.filter((state) => state.managed === true)
  return {
    nextSteps: [
      lockedNote,
      ...(required ? [`Your team requires ${pluginKey}, so it cannot be uninstalled.`] : []),
      managed.length > 0
        ? `Ask your team admin to drop ${names(managed)} from the team's plugin catalogs.`
        : 'Ask your team admin for help.'
    ],
    recoveryCommands: []
  }
}

/** Refusal when an install's exact catalog is gone and its repository is on this host only under
 *  several other spellings, so neither an update nor `--all`'s "catalog removed" pin may pick one. */
export async function catalogRegisteredTwiceError(
  pluginKey: string,
  installed: CatalogSource,
  sources: readonly PluginMarketplaceSourceState[],
  context: {
    /** Cached catalog reads, so the recovery keeps a catalog that still lists the plugin. */
    findPlugin: (sourceId: string, pluginKey: string) => Promise<unknown>
    required: boolean
  }
): Promise<PluginCliError | null> {
  const spellings = sources.filter(({ source }) => isSameCatalogSource(source, installed))
  if (spellings.length === 0 || installedCatalogSource(installed, sources)) {
    return null
  }
  const found = await Promise.all(
    spellings.map((state) => context.findPlugin(state.id, pluginKey).catch(() => null))
  )
  const listing = new Set(spellings.filter((_, index) => found[index]).map((state) => state.id))
  return new PluginCliError(
    PLUGIN_INSTALL_FAILED_CODE,
    `${installedCatalogMissingError(pluginKey, installed, sources)}.`,
    {
      pluginKey,
      catalog: installed.url,
      catalogs: spellings.map((state) => ({
        id: state.id,
        url: state.source.url,
        protected: isProtected(state),
        listsPlugin: listing.has(state.id)
      })),
      reason: PLUGIN_CATALOG_REGISTERED_TWICE,
      ...recovery(pluginKey, spellings, listing, context.required)
    }
  )
}
