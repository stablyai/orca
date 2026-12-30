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
import { SheetHeader } from '../../components/nav-bar/SheetHeader'
import type { HostProfile } from '../../host-catalog/host-profile'
import { SwitchRow } from '../../host-screen/workspace-options/workspace-option-rows'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { spacing } from '../../theme/mobile-theme'
import { HomeFilterButton } from './HomeFilterButton'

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

/** The Threads header's filter, and the sheet it opens. */
export function HomeThreadsFilter(props: FilterProps) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <HomeFilterButton count={agentsFilterCount(props.view)} onPress={() => setOpen(true)} />
      <AgentsFilterSheet visible={open} onClose={() => setOpen(false)} {...props} />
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
      </ListGroup>
    </BottomDrawer>
  )
}

const styles = StyleSheet.create({ header: { marginBottom: spacing.xs } })
