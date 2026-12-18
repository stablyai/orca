import { needsNewerTopo, type PluginListEntry } from '../list/plugin-list-entries'
import { pluginFilterKinds } from '../list/plugin-list-filter'
import { pluginAddedAgeMs } from '../../../../../shared/plugins/catalog/plugin-added-at'
import { pluginListedAt } from '../list/plugin-listed-at'

/** Rows the Popular chart ranks: four rows of the widest (three-column) grid. */
export const PLUGIN_POPULAR_LIMIT = 12

/** Cover cards the Top themes row offers; the grid shows as many as fit one row. */
export const PLUGIN_TOP_THEMES_LIMIT = 4

/** Rows New this week shows: two rows of the widest grid. Its See all lists every one. */
export const PLUGIN_NEWLY_ADDED_LIMIT = 6

/** New this week's window. Shorter than the website's 30-day "New" so the row stays fresh. */
export const PLUGIN_NEW_THIS_WEEK_DAYS = 7

// Why apart: looks and language packs sell on a picture, and their install counts dwarf tools'.
const LOOK_KINDS = new Set(['themes', 'icons', 'languages', 'translations'])
export const THEME_KINDS: ReadonlySet<string> = new Set(['themes', 'icons'])

export type PluginCatalogSort = 'popular' | 'newest' | 'name'

export type PluginHighlightView =
  | { highlight: 'new' }
  | { highlight: 'popular'; popularKeys: ReadonlySet<string> }

/** A plugin someone could install from a highlight row right now. */
function isOfferable(entry: PluginListEntry, topoVersion: string | null): boolean {
  const listing = entry.listing
  return Boolean(
    listing &&
    !entry.installed &&
    !listing.blockedByKillList &&
    !needsNewerTopo(entry.minimumOrca, topoVersion)
  )
}

function installCountOf(
  entry: PluginListEntry,
  installCounts: Readonly<Record<string, number>>
): number {
  const count = entry.installCountEligible ? installCounts[entry.pluginKey] : undefined
  return typeof count === 'number' && count > 0 ? count : 0
}

function byKey(a: PluginListEntry, b: PluginListEntry): number {
  return a.pluginKey < b.pluginKey ? -1 : a.pluginKey > b.pluginKey ? 1 : 0
}

function isLook(entry: PluginListEntry): boolean {
  const kinds = pluginFilterKinds(entry)
  return kinds.size > 0 && [...kinds].every((kind) => LOOK_KINDS.has(kind))
}

function mostInstalled(
  entries: readonly PluginListEntry[],
  installCounts: Readonly<Record<string, number>>,
  limit: number
): PluginListEntry[] {
  return entries
    .map((entry) => ({ entry, count: installCountOf(entry, installCounts) }))
    .filter(({ count }) => count > 0)
    .sort((a, b) => b.count - a.count || byKey(a.entry, b.entry))
    .slice(0, limit)
    .map(({ entry }) => entry)
}

function isOfferableTool(entry: PluginListEntry, topoVersion: string | null): boolean {
  return isOfferable(entry, topoVersion) && !isLook(entry)
}

export function collectPopularKeys(
  entries: readonly PluginListEntry[],
  installCounts: Readonly<Record<string, number>>,
  topoVersion: string | null
): ReadonlySet<string> {
  const keys = new Set<string>()
  for (const entry of entries) {
    if (isOfferableTool(entry, topoVersion) && installCountOf(entry, installCounts) > 0) {
      keys.add(entry.pluginKey)
    }
  }
  return keys
}

/** The most installed tools: everything but themes, icons and language packs, which rank apart. */
export function pickPopularPlugins(
  entries: readonly PluginListEntry[],
  installCounts: Readonly<Record<string, number>>,
  topoVersion: string | null
): PluginListEntry[] {
  return mostInstalled(
    entries.filter((entry) => isOfferableTool(entry, topoVersion)),
    installCounts,
    PLUGIN_POPULAR_LIMIT
  )
}

/** The most installed app themes and icon sets. */
export function pickTopThemes(
  entries: readonly PluginListEntry[],
  installCounts: Readonly<Record<string, number>>,
  topoVersion: string | null
): PluginListEntry[] {
  return mostInstalled(
    entries.filter(
      (entry) =>
        isOfferable(entry, topoVersion) &&
        [...pluginFilterKinds(entry)].some((kind) => THEME_KINDS.has(kind))
    ),
    installCounts,
    PLUGIN_TOP_THEMES_LIMIT
  )
}

/** Listed in the last week, the rule both New this week and its See all use. */
export function isNewPlugin(entry: PluginListEntry, now: number): boolean {
  const age = pluginAddedAgeMs(pluginListedAt(entry), now)
  return age !== null && age <= PLUGIN_NEW_THIS_WEEK_DAYS * 24 * 60 * 60 * 1000
}

/** This week's installable plugins, most installed first, newest breaking ties. Empty hides the row. */
export function pickNewlyAddedPlugins(
  entries: readonly PluginListEntry[],
  installCounts: Readonly<Record<string, number>>,
  topoVersion: string | null,
  now: number
): PluginListEntry[] {
  return sortCatalogEntries(
    entries.filter((entry) => isOfferable(entry, topoVersion) && isNewPlugin(entry, now)),
    'popular',
    {
      installCounts,
      catalogRank: (entry) => pluginAddedAgeMs(pluginListedAt(entry), now) ?? 0,
      now
    }
  ).slice(0, PLUGIN_NEWLY_ADDED_LIMIT)
}

/**
 * The browse list's order. Plugins without the sort's data (no public count, no listing date) keep
 * catalog order after the rest, so private catalogs stay together instead of interleaving.
 */
export function sortCatalogEntries(
  entries: readonly PluginListEntry[],
  sort: PluginCatalogSort,
  {
    installCounts,
    catalogRank,
    now,
    locale
  }: {
    installCounts: Readonly<Record<string, number>>
    catalogRank: (entry: PluginListEntry) => number
    now: number
    locale?: string
  }
): PluginListEntry[] {
  const key = (entry: PluginListEntry): number => {
    if (sort === 'popular') {
      return -installCountOf(entry, installCounts)
    }
    if (sort === 'newest') {
      const age = pluginAddedAgeMs(pluginListedAt(entry), now)
      return age === null ? Number.MAX_SAFE_INTEGER : age
    }
    return 0
  }
  const collator =
    sort === 'name' ? new Intl.Collator(locale, { sensitivity: 'base', numeric: true }) : null
  return entries
    .map((entry) => ({ entry, key: key(entry), rank: catalogRank(entry) }))
    .sort((a, b) =>
      collator
        ? collator.compare(a.entry.name, b.entry.name) || byKey(a.entry, b.entry)
        : a.key - b.key || a.rank - b.rank || byKey(a.entry, b.entry)
    )
    .map(({ entry }) => entry)
}
