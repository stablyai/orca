import { useTranslate } from '@/i18n/use-translate'
import { ToggleGroup, ToggleGroupItem } from '../../ui/toggle-group'
import { pluginCategoryLabel } from './plugin-category-label'
import { PluginCategoryIcon } from './PluginCategoryBadge'
import type { PluginListEntry } from './plugin-list-entries'
import { pluginFilterCategories, type PluginListFilter } from './plugin-list-filter'

/** A chart can select several kinds together. A new chip replaces the selection. */
export function PluginCategoryChips({
  entries,
  filter,
  onChange
}: {
  entries: readonly PluginListEntry[]
  filter: PluginListFilter
  onChange: (filter: PluginListFilter) => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const categories = pluginFilterCategories(entries).map(([category]) => category)
  if (categories.length === 0) {
    return null
  }
  return (
    <ToggleGroup
      type="multiple"
      variant="segmented"
      size="xs"
      spacing={1}
      value={[...filter.categories]}
      onValueChange={(next) => onChange({ ...filter, categories: new Set(next.slice(-1)) })}
      aria-label={t('auto.components.settings.PluginFilterPopover.kind', 'Category')}
      className="flex-wrap"
    >
      {categories.map((category) => (
        <ToggleGroupItem key={category} value={category}>
          <PluginCategoryIcon category={category} />
          {pluginCategoryLabel(category, t)}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  )
}
