import React from 'react'
import type { AutomationHostCatalogEntry } from '../hosts/automation-host-catalog-types'
import type { AutomationListArrowKey } from './automation-list-keyboard-navigation'
import { clampAutomationListSearchQueryInput } from './automation-list-search-query'
import type { AutomationListFilter, AutomationListViewItem } from './automation-list-view'
import { AutomationListSearchField } from './AutomationListSearchField'
import { AutomationListFilterMenu } from './AutomationListFilterMenu'
import { AutomationPromptCacheButton } from './AutomationPromptCacheButton'

type AutomationListToolbarProps = {
  listSearchQuery: string
  isListSearchQueryTooLarge: boolean
  onListSearchQueryChange: (query: string) => void
  onSearchArrowNavigate: (key: AutomationListArrowKey) => void
  onSearchEnter: () => void
  listFilter: AutomationListFilter
  onListFilterChange: (filter: AutomationListFilter) => void
  hostEntries: readonly AutomationHostCatalogEntry[]
  /** The listed automations, after search and filters; the cache summary covers these. */
  listItems: readonly AutomationListViewItem[]
  desktopAliasEnvironmentId: string | null
}

export function AutomationListToolbar({
  listSearchQuery,
  isListSearchQueryTooLarge,
  onListSearchQueryChange,
  onSearchArrowNavigate,
  onSearchEnter,
  listFilter,
  onListFilterChange,
  hostEntries,
  listItems,
  desktopAliasEnvironmentId
}: AutomationListToolbarProps): React.JSX.Element {
  return (
    <>
      <AutomationPromptCacheButton
        items={listItems}
        desktopAliasEnvironmentId={desktopAliasEnvironmentId}
      />
      <AutomationListFilterMenu
        filter={listFilter}
        onChange={onListFilterChange}
        hostEntries={hostEntries}
      />
      <AutomationListSearchField
        query={listSearchQuery}
        isTooLarge={isListSearchQueryTooLarge}
        onQueryChange={(query) =>
          onListSearchQueryChange(clampAutomationListSearchQueryInput(query))
        }
        onClear={() => onListSearchQueryChange('')}
        onArrowNavigate={onSearchArrowNavigate}
        onEnter={onSearchEnter}
      />
    </>
  )
}
