import { Plus, SlidersHorizontal } from 'lucide-react-native'
import { useState } from 'react'
import {
  AGENT_LIST_GROUP_BY_CHOICES,
  DEFAULT_AGENT_LIST_VIEW,
  type AgentListGroupBy,
  type AgentListView
} from '../../agents/agent-list-model'
import { BottomDrawer } from '../../components/bottom-drawer/BottomDrawer'
import { BottomSearchBar } from '../../components/nav-bar/BottomSearchBar'
import type { HostProfile } from '../../host-catalog/host-profile'
import {
  PaddedListSection,
  SwitchRow
} from '../../host-screen/workspace-options/workspace-option-rows'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { ListRow } from '../../ui/components/ListRow'
import { SheetHeader } from '../../ui/components/sheet-header'
import { View } from '../../ui/primitives'

type FilterProps = {
  /** Group by Computer is offered only with more than one. */
  hosts: readonly HostProfile[]
  view: AgentListView
  onViewChange: (view: AgentListView) => void
}

/** How many choices differ from the defaults; the filter button shows it. The computer is the title's. */
function agentsFilterCount(view: AgentListView): number {
  return [
    view.groupBy !== DEFAULT_AGENT_LIST_VIEW.groupBy,
    view.unreadOnly !== DEFAULT_AGENT_LIST_VIEW.unreadOnly,
    view.showWorkers !== DEFAULT_AGENT_LIST_VIEW.showWorkers
  ].filter(Boolean).length
}

/** The Agents tab's bar above the tabs, like the workspace list's: filter, search, and + for new work. */
export function MobileHomeAgentsBottomBar({
  query,
  onQueryChange,
  onCoveredHeightChange,
  onNewWorkspace,
  ...filters
}: FilterProps & {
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
        placeholder={t('agents.search.placeholder', 'Search agents')}
        // The tab bar under it already keeps clear of the home indicator.
        bottomInset={0}
        leading={{
          icon: SlidersHorizontal,
          accessibilityLabel:
            count === 0
              ? t('agents.filterSheet.title', 'Filter')
              : t('agents.filterSheet.activeLabel', 'Filter, {{count}} active', { count }),
          onPress: () => setShowFilters(true),
          badge: count
        }}
        primary={
          onNewWorkspace
            ? {
                icon: Plus,
                accessibilityLabel: t('home.bottomBar.newWorkspace', 'New workspace'),
                onPress: onNewWorkspace
              }
            : undefined
        }
        onCoveredHeightChange={onCoveredHeightChange}
      />
      <AgentsFilterSheet visible={showFilters} onClose={() => setShowFilters(false)} {...filters} />
    </>
  )
}

// Tasks' filter sheet: rows apply as they're tapped, Done closes.
function AgentsFilterSheet({
  visible,
  onClose,
  hosts,
  view,
  onViewChange
}: FilterProps & { visible: boolean; onClose: () => void }) {
  const t = useMobileTranslation()
  const groupByLabels: Record<AgentListGroupBy, string> = {
    status: t('agents.groupBy.status', 'Status'),
    workspace: t('agents.groupBy.workspace', 'Workspace'),
    project: t('agents.groupBy.project', 'Project'),
    agent: t('agents.groupBy.agent', 'Agent'),
    desktop: t('agents.groupBy.computer', 'Computer')
  }
  return (
    <BottomDrawer visible={visible} onClose={onClose}>
      {/* The drawer pads its content by 16; Paper's header keeps its own inset from the sheet's edge. */}
      <View className="-mx-4">
        <SheetHeader
          kind="form"
          title={t('agents.filterSheet.title', 'Filter')}
          cancel={{
            label: t('agents.filterSheet.reset', 'Reset'),
            onPress: () => onViewChange(DEFAULT_AGENT_LIST_VIEW),
            disabled: agentsFilterCount(view) === 0
          }}
          confirm={{ label: t('agents.filterSheet.done', 'Done'), onPress: onClose }}
        />
      </View>
      <PaddedListSection header={t('agents.options.groupBy', 'Group by')} first>
        {AGENT_LIST_GROUP_BY_CHOICES.filter(
          // Grouping one computer's agents by computer is one group; keep it only while picked.
          (groupBy) => groupBy !== 'desktop' || hosts.length > 1 || view.groupBy === groupBy
        ).map((groupBy) => (
          <ListRow
            key={groupBy}
            title={groupByLabels[groupBy]}
            selected={view.groupBy === groupBy}
            role="radio"
            onPress={() => onViewChange({ ...view, groupBy })}
          />
        ))}
      </PaddedListSection>
      <PaddedListSection header={t('agents.filterSheet.show', 'Show')}>
        <SwitchRow
          label={t('agents.options.unreadOnly', 'Unread only')}
          value={view.unreadOnly}
          onChange={(unreadOnly) => onViewChange({ ...view, unreadOnly })}
        />
        <SwitchRow
          label={t('agents.filterSheet.workers', 'Workers')}
          accessibilityLabel={t('agents.options.showWorkers', 'Show worker agents')}
          value={view.showWorkers}
          onChange={(showWorkers) => onViewChange({ ...view, showWorkers })}
        />
      </PaddedListSection>
      <View className="h-4" />
    </BottomDrawer>
  )
}
