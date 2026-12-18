import { Plus, SlidersHorizontal } from 'lucide-react-native'
import { useState } from 'react'
import { StyleSheet, View } from 'react-native'
import type { AgentExecutionHost } from '../../agents/agent-list-rows'
import {
  AGENT_LIST_GROUP_BY_CHOICES,
  DEFAULT_AGENT_LIST_VIEW,
  type AgentListGroupBy,
  type AgentListView,
  type buildAgentList
} from '../../agents/agent-list-model'
import {
  BottomDrawer,
  OptionPager,
  useOptionPager
} from '../../components/bottom-drawer/BottomDrawer'
import { BottomDrawerModalHost } from '../../components/bottom-drawer/bottom-drawer-modal-host'
import { useBottomDrawerModalHostBackClaim } from '../../components/bottom-drawer/bottom-drawer-modal-host-scope'
import { ListGroup, ListRow, SectionHeader } from '../../components/list/ListGroup'
import { BottomSearchBar } from '../../components/nav-bar/BottomSearchBar'
import { SheetHeader } from '../../components/nav-bar/SheetHeader'
import type { PickerOption } from '../../components/sheets/PickerModal'
import {
  ChoiceRows,
  DrillRow,
  SwitchRow
} from '../../host-screen/workspace-options/workspace-option-rows'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useBackClaim } from '../../navigation/use-back-claim'
import { spacing } from '../../theme/mobile-theme'

type FilterProps = {
  computers: readonly PickerOption[]
  executionHosts: ReturnType<typeof buildAgentList>['executionHosts']
  unavailableReason: string
  view: AgentListView
  isTemporary: boolean
  onViewChange: (view: AgentListView | 'reset') => void
}

/** How many choices differ from the defaults; the filter button shows it. The computer is the title's. */
function agentsFilterCount(view: AgentListView): number {
  return [
    view.groupBy !== DEFAULT_AGENT_LIST_VIEW.groupBy,
    view.executionHost !== null,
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
  const close = () => setShowFilters(false)
  return (
    <>
      <BottomSearchBar
        value={query}
        onChangeText={onQueryChange}
        placeholder={t('homeSessions.search', 'Search sessions')}
        // The tab bar under it already keeps clear of the home indicator.
        bottomInset={0}
        leadingWithSearch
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
      <BottomDrawerModalHost>
        <AgentsFilterSheet visible={showFilters} onClose={close} {...filters} />
      </BottomDrawerModalHost>
    </>
  )
}

function AgentsFilterSheet({
  visible,
  onClose,
  computers,
  executionHosts: { options, selected, missing },
  unavailableReason,
  view,
  isTemporary,
  onViewChange
}: FilterProps & { visible: boolean; onClose: () => void }) {
  const t = useMobileTranslation()
  const pager = useOptionPager<'hosts'>()
  function back() {
    pager.close()
    return true
  }
  const onBack = visible && pager.page ? back : null
  useBottomDrawerModalHostBackClaim(onBack)
  useBackClaim(onBack)
  const hostTitle = t('agents.filterSheet.executionHost', 'Execution host')
  const allHosts = t('agents.filterSheet.allHosts', 'All hosts')
  const done = { label: t('agents.filterSheet.done', 'Done'), onPress: onClose }
  const groupByLabels: Record<AgentListGroupBy, string> = {
    status: t('agents.groupBy.status', 'Status'),
    workspace: t('agents.groupBy.workspace', 'Workspace'),
    project: t('agents.groupBy.project', 'Project'),
    agent: t('agents.groupBy.agent', 'Agent'),
    desktop: t('agents.groupBy.computer', 'Computer')
  }
  const main = (
    <>
      <View style={styles.header}>
        <SheetHeader
          title={t('agents.filterSheet.title', 'Filter')}
          leading={{
            label: t('agents.filterSheet.reset', 'Reset'),
            onPress: () => onViewChange('reset'),
            disabled: !isTemporary && agentsFilterCount(view) === 0
          }}
          trailing={done}
        />
      </View>
      <SectionHeader title={t('agents.options.groupBy', 'Group by')} first />
      <ChoiceRows
        choices={AGENT_LIST_GROUP_BY_CHOICES.filter(
          (group) => group !== 'desktop' || computers.length > 1 || view.groupBy === group
        ).map((id) => ({ id, label: groupByLabels[id] }))}
        selected={view.groupBy}
        onSelect={(groupBy) => onViewChange({ ...view, groupBy })}
      />
      <SectionHeader title={t('agents.filterSheet.show', 'Show')} />
      <ListGroup>
        <DrillRow
          label={hostTitle}
          value={selected?.label ?? allHosts}
          onPress={() => pager.open('hosts')}
        />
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
    </>
  )
  function hostChoices() {
    const byId = new Map(computers.map((computer) => [computer.value, computer]))
    const names = labelCounts(computers.map((computer) => computer.label))
    const labelKey = (host: AgentExecutionHost) => JSON.stringify([host.computerId, host.label])
    const labels = labelCounts(options.map(labelKey))
    const keyOf = (host: AgentExecutionHost) => JSON.stringify([host.computerId, host.id, host.via])
    const selectedKey = missing ? 'missing' : selected && keyOf(selected)
    function row(host: AgentExecutionHost, subtitle?: string, disabled = false) {
      const key = disabled ? 'missing' : keyOf(host)
      return (
        <ListRow
          key={key}
          title={host.label}
          subtitle={subtitle}
          accessibilityLabel={subtitle ? `${host.label}, ${subtitle}` : host.label}
          selected={key === selectedKey}
          disabled={disabled}
          onPress={() => pick(host)}
        />
      )
    }
    function pick(executionHost: AgentExecutionHost | null) {
      onViewChange({ ...view, executionHost })
      pager.close()
    }
    return (
      <ListGroup>
        <ListRow title={allHosts} selected={!selected} onPress={() => pick(null)} />
        {missing && selected && row(selected, unavailableReason, true)}
        {options.map((host) => {
          const computer = byId.get(host.computerId)
          const remote = host.id !== 'local'
          const via =
            remote &&
            computer &&
            t('agents.filterSheet.viaComputer', 'Via {{computer}}', { computer: computer.label })
          const endpoint = computer && names.get(computer.label) !== 1 && computer.subtitle
          const id = remote && labels.get(labelKey(host)) !== 1 && (host.via ?? host.id)
          return row(host, [via, endpoint, id].filter(Boolean).join(' · ') || undefined)
        })}
      </ListGroup>
    )
  }
  const page = pager.page ? (
    <>
      <SheetHeader
        title={hostTitle}
        onBack={{
          label: t('agents.filterSheet.backToFilter', 'Back to Filter'),
          onPress: pager.close
        }}
        trailing={done}
      />
      {hostChoices()}
    </>
  ) : null
  return (
    <BottomDrawer
      visible={visible}
      onClose={onClose}
      onAfterClose={pager.forget}
      scrollResetKey={pager.page}
    >
      <OptionPager pager={pager} main={main} page={page} />
    </BottomDrawer>
  )
}

function labelCounts(labels: string[]) {
  const counts = new Map<string, number>()
  for (const label of labels) {
    counts.set(label, (counts.get(label) ?? 0) + 1)
  }
  return counts
}

const styles = StyleSheet.create({ header: { marginBottom: spacing.xs } })
