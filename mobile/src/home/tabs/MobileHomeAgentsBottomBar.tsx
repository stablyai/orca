import { Plus, SlidersHorizontal } from 'lucide-react-native'
import { useState } from 'react'
import { StyleSheet, View } from 'react-native'
import {
  AGENT_LIST_GROUP_BY_CHOICES,
  DEFAULT_AGENT_LIST_VIEW,
  type AgentListGroupBy,
  type AgentListView
} from '../../agents/agent-list-model'
import { BottomDrawer } from '../../components/bottom-drawer/BottomDrawer'
import { ListGroup, ListRow, SectionHeader } from '../../components/list/ListGroup'
import { BottomSearchBar } from '../../components/nav-bar/BottomSearchBar'
import { SheetHeader } from '../../components/nav-bar/SheetHeader'
import type { HostProfile } from '../../host-catalog/host-profile'
import { SwitchRow } from '../../host-screen/workspace-options/workspace-option-rows'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { spacing } from '../../theme/mobile-theme'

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
    view.workingOnly !== DEFAULT_AGENT_LIST_VIEW.workingOnly,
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
      <View style={styles.header}>
        <SheetHeader
          title={t('agents.filterSheet.title', 'Filter')}
          leading={{
            label: t('agents.filterSheet.reset', 'Reset'),
            onPress: () => onViewChange(DEFAULT_AGENT_LIST_VIEW),
            disabled: agentsFilterCount(view) === 0
          }}
          trailing={{ label: t('agents.filterSheet.done', 'Done'), onPress: onClose }}
        />
      </View>
      <SectionHeader title={t('agents.options.groupBy', 'Group by')} first />
      <ListGroup>
        {AGENT_LIST_GROUP_BY_CHOICES.filter(
          // Grouping one computer's agents by computer is one group; keep it only while picked.
          (groupBy) => groupBy !== 'desktop' || hosts.length > 1 || view.groupBy === groupBy
        ).map((groupBy) => (
          <ListRow
            key={groupBy}
            title={groupByLabels[groupBy]}
            selected={view.groupBy === groupBy}
            accessibilityRole="radio"
            onPress={() => onViewChange({ ...view, groupBy })}
          />
        ))}
      </ListGroup>
      <SectionHeader title={t('agents.filterSheet.show', 'Show')} />
      <ListGroup>
        <SwitchRow
          label={t('agents.options.workingOnly', 'Working')}
          accessibilityLabel={t('agents.options.workingOnlyA11y', 'Show only working agents')}
          value={view.workingOnly}
          onChange={(workingOnly) => onViewChange({ ...view, workingOnly })}
        />
        <SwitchRow
          label={t('agents.options.unreadOnly', 'Unread')}
          accessibilityLabel={t('agents.options.unreadOnlyA11y', 'Show only unread agents')}
          value={view.unreadOnly}
          onChange={(unreadOnly) => onViewChange({ ...view, unreadOnly })}
        />
        <SwitchRow
          label={t('agents.filterSheet.workers', 'Workers')}
          accessibilityLabel={t('agents.options.showWorkers', 'Show worker agents')}
          value={view.showWorkers}
          onChange={(showWorkers) => onViewChange({ ...view, showWorkers })}
        />
      </ListGroup>
    </BottomDrawer>
  )
}

const styles = StyleSheet.create({ header: { marginBottom: spacing.xs } })
