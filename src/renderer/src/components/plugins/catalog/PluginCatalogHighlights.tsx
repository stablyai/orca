import { ChevronRight } from 'lucide-react'
import { useNow } from '@/lib/window-activity/use-now'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { formatAddedAgo } from '../../../../../shared/plugins/catalog/plugin-added-at'
import { usePluginInstallCountsStore } from '@/store/plugins/installation/plugin-install-counts'
import { Button } from '../../ui/button'
import { PluginListGroup } from '../list/PluginListGroup'
import type { PluginListEntry } from '../list/plugin-list-entries'
import { pluginListedAt } from '../list/plugin-listed-at'
import { CatalogCard, type CatalogCardHandlers } from './PluginCatalogGroups'
import {
  pickNewlyAddedPlugins,
  pickPopularPlugins,
  pickTopThemes,
  type PluginHighlightView
} from './plugin-catalog-highlights'

function SeeAll({ label, onClick }: { label: string; onClick: () => void }): React.JSX.Element {
  const t = useTranslate()
  return (
    <Button variant="ghost-muted" size="xs" className="-my-1" aria-label={label} onClick={onClick}>
      {t('auto.components.plugins.PluginCatalogHighlights.seeAll', 'See all')}
      <ChevronRight />
    </Button>
  )
}

/**
 * The storefront above All plugins: a Popular chart of tools, the top themes as pictures, and
 * what's new. Each "See all" jumps to All plugins, sorted or filtered to match.
 */
export function PluginCatalogHighlights({
  entries,
  orcaVersion,
  cardHandlers,
  onSeeAll,
  onSeeThemes
}: {
  /** Installed and listed plugins; the rows offer only ones that can be installed now. */
  entries: readonly PluginListEntry[]
  orcaVersion: string | null
  cardHandlers: CatalogCardHandlers
  onSeeAll: (highlight: PluginHighlightView) => void
  onSeeThemes: () => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const installCounts = usePluginInstallCountsStore((state) => state.counts)
  const now = useNow(60_000)
  const popular = pickPopularPlugins(entries, installCounts, orcaVersion)
  const themes = pickTopThemes(entries, installCounts, orcaVersion)
  const newlyAdded = pickNewlyAddedPlugins(entries, installCounts, orcaVersion, now)
  if (popular.length === 0 && themes.length === 0 && newlyAdded.length === 0) {
    return null
  }
  const addedLabel = (entry: PluginListEntry): string | undefined => {
    const addedAt = pluginListedAt(entry)
    const ago =
      addedAt &&
      formatAddedAgo(addedAt, now, {
        locale: intlLocale,
        justNow: t('auto.components.plugins.PluginCatalogHighlights.justNow', 'just now')
      })
    return ago
      ? t('auto.components.plugins.PluginCatalogHighlights.added', 'Added {{value0}}', {
          value0: ago
        })
      : undefined
  }
  const seePopular = (): void => {
    const ranked = pickPopularPlugins(entries, installCounts, orcaVersion, Infinity)
    const popularKeys = new Set(ranked.map((entry) => entry.pluginKey))
    onSeeAll({ highlight: 'popular', popularKeys })
  }
  const popularTitle = t('auto.components.plugins.PluginCatalogHighlights.popular', 'Popular')
  const themesTitle = t('auto.components.plugins.PluginCatalogHighlights.topThemes', 'Top themes')
  const newTitle = t('auto.components.plugins.PluginCatalogHighlights.newThisWeek', 'New this week')
  const seeAllLabel = (title: string): string =>
    t('auto.components.plugins.PluginCatalogHighlights.seeAllLabel', 'See all: {{value0}}', {
      value0: title
    })
  return (
    <>
      {popular.length > 0 ? (
        <PluginListGroup
          layout="compact"
          compactMobileCap={6}
          group="popular"
          title={popularTitle}
          detail={t(
            'auto.components.plugins.PluginCatalogHighlights.popularDetail',
            'most installed tools'
          )}
          aside={<SeeAll label={seeAllLabel(popularTitle)} onClick={seePopular} />}
        >
          {popular.map((entry, index) => (
            <CatalogCard
              key={entry.pluginKey}
              entry={entry}
              handlers={cardHandlers}
              variant="compact"
              rank={index + 1}
            />
          ))}
        </PluginListGroup>
      ) : null}
      {themes.length > 0 ? (
        <PluginListGroup
          layout="grid"
          oneRow
          group="themes"
          title={themesTitle}
          detail={t(
            'auto.components.plugins.PluginCatalogHighlights.topThemesDetail',
            'themes and icons'
          )}
          aside={<SeeAll label={seeAllLabel(themesTitle)} onClick={onSeeThemes} />}
        >
          {themes.map((entry) => (
            <CatalogCard key={entry.pluginKey} entry={entry} handlers={cardHandlers} />
          ))}
        </PluginListGroup>
      ) : null}
      {newlyAdded.length > 0 ? (
        <PluginListGroup
          layout="compact"
          compactMobileCap={3}
          group="newest"
          title={newTitle}
          aside={
            <SeeAll label={seeAllLabel(newTitle)} onClick={() => onSeeAll({ highlight: 'new' })} />
          }
        >
          {newlyAdded.map((entry) => (
            <CatalogCard
              key={entry.pluginKey}
              entry={entry}
              handlers={cardHandlers}
              variant="compact"
              metaDetail={addedLabel(entry)}
            />
          ))}
        </PluginListGroup>
      ) : null}
    </>
  )
}
