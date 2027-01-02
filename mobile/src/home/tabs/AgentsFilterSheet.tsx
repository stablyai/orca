import { useMemo, useState } from 'react'
import { StyleSheet, View } from 'react-native'
import { foldSearchText } from '../../../../src/shared/locale-lowercase-index'
import {
  includesComposedSearchText,
  toComposedSearchQuery
} from '../../../../src/shared/quick-open/quick-open-path-search'
import {
  AGENT_LIST_GROUP_BY_CHOICES,
  agentListProjects,
  DEFAULT_AGENT_LIST_VIEW,
  type AgentListGroupBy,
  type AgentListProject,
  type AgentListView
} from '../../agents/agent-list-model'
import type { AgentListInput } from '../../agents/agent-list-rows'
import {
  BottomDrawer,
  OptionPager,
  useOptionPager
} from '../../components/bottom-drawer/BottomDrawer'
import { BottomDrawerModalHost } from '../../components/bottom-drawer/bottom-drawer-modal-host'
import { MobileSearchField } from '../../components/controls/MobileSearchField'
import { ListGroup, ListRow, SectionHeader } from '../../components/list/ListGroup'
import { SheetHeader } from '../../components/nav-bar/SheetHeader'
import type { HostProfile } from '../../host-catalog/host-profile'
import {
  CheckRow,
  DrillRow,
  SwitchRow
} from '../../host-screen/workspace-options/workspace-option-rows'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { SettingsEmptyRow } from '../../settings/settings-screen-frame'
import { spacing } from '../../theme/mobile-theme'
import { homeComputerTitle } from '../workspaces/use-home-workspace-sections'

export type AgentsFilterProps = {
  /** Group by Computer is offered only with more than one. */
  hosts: readonly HostProfile[]
  view: AgentListView
  /** Screen default for badge count and Reset; falls back to `DEFAULT_AGENT_LIST_VIEW`. */
  defaultView?: AgentListView
  onViewChange: (view: AgentListView) => void
  /** The agents whose projects the sheet offers. */
  agentList: AgentListInput
  hostFilter: string | null
}

/** How many choices differ from the defaults; the filter button shows it. The computer is the title's. */
export function agentsFilterCount(
  view: AgentListView,
  defaultView: AgentListView = DEFAULT_AGENT_LIST_VIEW
): number {
  return [
    view.groupBy !== defaultView.groupBy,
    view.projects.length > 0,
    view.unreadOnly !== defaultView.unreadOnly,
    view.showWorkers !== defaultView.showWorkers,
    view.showClosed !== defaultView.showClosed
  ].filter(Boolean).length
}

/** Tasks' filter sheet: rows apply as they're tapped, Done closes. */
export function AgentsFilterSheet({
  visible,
  onClose,
  ...filters
}: AgentsFilterProps & { visible: boolean; onClose: () => void }) {
  const pager = useOptionPager<'projects'>()
  return (
    // Hosted so Android's Back on the Projects page returns to the filters instead of closing the sheet.
    <BottomDrawerModalHost>
      <BottomDrawer
        visible={visible}
        onClose={onClose}
        onAfterClose={pager.forget}
        scrollResetKey={pager.page}
      >
        <AgentsFilterContent {...filters} pager={pager} onDone={onClose} />
      </BottomDrawer>
    </BottomDrawerModalHost>
  )
}

// Its own component so the project list is built only while the sheet is open.
function AgentsFilterContent({
  hosts,
  view,
  defaultView = DEFAULT_AGENT_LIST_VIEW,
  onViewChange,
  agentList,
  hostFilter,
  pager,
  onDone
}: AgentsFilterProps & {
  pager: ReturnType<typeof useOptionPager<'projects'>>
  onDone: () => void
}) {
  const t = useMobileTranslation()
  const projects = useMemo(() => {
    const listed = agentListProjects(agentList, hostFilter, view.showClosed)
    const keys = new Set(listed.map((project) => project.key))
    // A picked project with no thread now stays, so it can be unpicked.
    return [...view.projects.filter((project) => !keys.has(project.key)), ...listed]
  }, [agentList, hostFilter, view.projects, view.showClosed])
  const projectsOpen = pager.page === 'projects'
  const groupByLabels: Record<AgentListGroupBy, string> = {
    none: t('agents.groupBy.none', 'None'),
    project: t('agents.groupBy.project', 'Project'),
    workspace: t('agents.groupBy.workspace', 'Workspace'),
    status: t('agents.groupBy.status', 'Status'),
    'pull-request': t('agents.groupBy.pullRequest', 'Pull request'),
    agent: t('agents.groupBy.agent', 'Agent'),
    desktop: t('agents.groupBy.computer', 'Computer')
  }
  const done = { label: t('agents.filterSheet.done', 'Done'), onPress: onDone }
  const projectsLabel = t('agents.filterSheet.projects', 'Projects')
  const picked = view.projects
  const main = (
    <>
      <View style={styles.header}>
        <SheetHeader
          title={t('agents.filterSheet.title', 'Filter')}
          leading={{
            label: t('agents.filterSheet.reset', 'Reset'),
            onPress: () => onViewChange(defaultView),
            disabled: agentsFilterCount(view, defaultView) === 0
          }}
          trailing={done}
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
        <DrillRow
          label={projectsLabel}
          value={
            picked.length === 0
              ? t('agents.filterSheet.all', 'All')
              : picked.length === 1
                ? (picked[0]?.name ?? '')
                : t('hostScreen.workspaceOptionControls.selectedCount', '{{count}} of {{total}}', {
                    count: picked.length,
                    total: projects.length
                  })
          }
          onPress={() => pager.open('projects')}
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
        <SwitchRow
          label={t('agents.filterSheet.closedThreads', 'Closed threads')}
          value={view.showClosed}
          onChange={(showClosed) => onViewChange({ ...view, showClosed })}
        />
      </ListGroup>
    </>
  )
  const page = projectsOpen ? (
    <>
      <SheetHeader
        title={projectsLabel}
        onBack={{
          label: t('agents.filterSheet.backToFilter', 'Back to Filter'),
          onPress: pager.close
        }}
        trailing={done}
      />
      <ProjectChoices
        projects={projects}
        // Two computers can each hold a project of the same name, and one picked earlier stays listed.
        hosts={new Set(projects.map(({ hostId: id }) => id)).size > 1 ? hosts : []}
        picked={picked}
        onPick={(next) => onViewChange({ ...view, projects: next })}
      />
    </>
  ) : null
  return <OptionPager pager={pager} main={main} page={page} />
}

function ProjectChoices(props: {
  projects: readonly AgentListProject[]
  hosts: readonly HostProfile[]
  picked: readonly AgentListProject[]
  onPick: (projects: readonly AgentListProject[]) => void
}) {
  const t = useMobileTranslation()
  const { picked, onPick } = props
  const [query, setQuery] = useState('')
  const needle = toComposedSearchQuery(foldSearchText(query.trim()))
  const shown = props.projects.filter(
    ({ name }) => !needle.lower || includesComposedSearchText(foldSearchText(name), needle)
  )
  const computerOf = new Map(props.hosts.map((host) => [host.id, homeComputerTitle(host)]))
  return (
    <>
      <View style={styles.search}>
        <MobileSearchField
          value={query}
          onChangeText={setQuery}
          placeholder={t(
            'hostScreen.workspaceOptionControls.searchProjectsPlaceholder',
            'Search projects…'
          )}
          accessibilityLabel={t(
            'hostScreen.workspaceOptionControls.searchProjects',
            'Search projects'
          )}
        />
      </View>
      <ListGroup>
        <CheckRow
          key="all"
          label={t('hostScreen.workspaceOptionControls.allProjects', 'All projects')}
          checked={picked.length === 0}
          onPress={() => onPick([])}
        />
        {shown.map((project) => {
          const { key, name, hostId, server } = project
          const detail = [hostId ? computerOf.get(hostId) : null, server].filter(Boolean)
          const checked = picked.some((other) => other.key === key)
          return (
            <CheckRow
              key={key}
              label={name}
              detail={detail.join(' · ') || undefined}
              checked={checked}
              onPress={() =>
                onPick(checked ? picked.filter((other) => other.key !== key) : [...picked, project])
              }
            />
          )
        })}
        {needle.lower && shown.length === 0 ? (
          <SettingsEmptyRow>
            {t('bots.skills.noMatch', 'No projects match your search.')}
          </SettingsEmptyRow>
        ) : null}
      </ListGroup>
    </>
  )
}

const styles = StyleSheet.create({
  header: { marginBottom: spacing.xs },
  search: { marginTop: spacing.md, marginBottom: spacing.lg }
})
