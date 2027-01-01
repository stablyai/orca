import { Plus, ListFilter } from 'lucide-react-native'
import { useState } from 'react'
import { BottomSearchBar } from '../../components/nav-bar/BottomSearchBar'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { AgentsFilterSheet, agentsFilterCount, type AgentsFilterProps } from './AgentsFilterSheet'

/** The Agents tab's bar above the tabs, like the workspace list's: filter, search, and + for new work. */
export function MobileHomeAgentsBottomBar({
  query,
  onQueryChange,
  onCoveredHeightChange,
  onNewWorkspace,
  ...filters
}: AgentsFilterProps & {
  query: string
  onQueryChange: (query: string) => void
  onCoveredHeightChange: (height: number) => void
  /** Absent while no computer is connected to start one on. */
  onNewWorkspace?: () => void
}) {
  const t = useMobileTranslation()
  const [showFilters, setShowFilters] = useState(false)
  const count = agentsFilterCount(filters.view)
  return (
    <>
      <BottomSearchBar
        value={query}
        onChangeText={onQueryChange}
        placeholder={t('homeSessions.search', 'Search threads')}
        // The tab bar under it already keeps clear of the home indicator.
        bottomInset={0}
        grouped
        inColumn
        leading={{
          icon: ListFilter,
          accessibilityLabel:
            count === 0
              ? t('agents.filterSheet.title', 'Filter')
              : t('agents.filterSheet.activeLabel', 'Filter, {{count}} active', { count }),
          onPress: () => setShowFilters(true),
          badge: count
        }}
        primary={
          filters.hosts.length > 0
            ? {
                icon: Plus,
                accessibilityLabel: t('home.bottomBar.new', 'New'),
                onPress: () => onNewWorkspace?.(),
                disabled: !onNewWorkspace
              }
            : undefined
        }
        onCoveredHeightChange={onCoveredHeightChange}
      />
      <AgentsFilterSheet visible={showFilters} onClose={() => setShowFilters(false)} {...filters} />
    </>
  )
}
