import {
  AGENT_LIST_GROUP_BY_CHOICES,
  DEFAULT_AGENT_LIST_VIEW,
  type AgentListGroupBy,
  type AgentListView
} from '../../agents/agent-list-model'
import { ListFilter, Plus } from '../../components/icons/app-icons'
import type { MenuItem } from '../../components/menu/native-menu-items'
import type { ActionSheetAction } from '../../components/sheets/ActionSheetModal'
import type { HostProfile } from '../../host-catalog/host-profile'
import type { Translate } from '../../i18n/mobile-i18n'
import type { HomeTabHeaderAction } from './home-tab-header-props'
import {
  DEFAULT_HOME_BOTS_FILTER,
  homeBotsFilterCount,
  type HomeBotsFilter
} from './MobileHomeBotsBottomBar'

/** How many Agents choices differ from the defaults; the filter button shows it. The computer is the title's. */
export function agentsFilterCount(view: AgentListView): number {
  return [
    view.groupBy !== DEFAULT_AGENT_LIST_VIEW.groupBy,
    view.unreadOnly !== DEFAULT_AGENT_LIST_VIEW.unreadOnly,
    view.showWorkers !== DEFAULT_AGENT_LIST_VIEW.showWorkers
  ].filter(Boolean).length
}

export function agentGroupByLabels(t: Translate): Record<AgentListGroupBy, string> {
  return {
    status: t('agents.groupBy.status', 'Status'),
    workspace: t('agents.groupBy.workspace', 'Workspace'),
    project: t('agents.groupBy.project', 'Project'),
    agent: t('agents.groupBy.agent', 'Agent'),
    desktop: t('agents.groupBy.computer', 'Computer')
  }
}

/** Grouping one computer's agents by computer is one group; keep it only while picked. */
export function agentGroupByChoices(
  hosts: readonly HostProfile[],
  view: AgentListView
): AgentListGroupBy[] {
  return AGENT_LIST_GROUP_BY_CHOICES.filter(
    (groupBy) => groupBy !== 'desktop' || hosts.length > 1 || view.groupBy === groupBy
  )
}

// The drawn filter sheet as a header menu: checkable rows, Reset last.
function filterHeaderAction(
  t: Translate,
  count: number,
  groups: (readonly MenuItem[])[],
  onReset: () => void
): HomeTabHeaderAction {
  return {
    id: 'filter',
    icon: ListFilter,
    label:
      count === 0
        ? t('agents.filterSheet.title', 'Filter')
        : t('agents.filterSheet.activeLabel', 'Filter, {{count}} active', { count }),
    badge: count,
    menu: [
      ...groups,
      [
        {
          id: 'reset',
          label: t('agents.filterSheet.reset', 'Reset'),
          disabled: count === 0,
          onPress: onReset
        }
      ]
    ]
  }
}

export function agentsFilterHeaderAction(props: {
  t: Translate
  hosts: readonly HostProfile[]
  view: AgentListView
  onViewChange: (view: AgentListView) => void
}): HomeTabHeaderAction {
  const { t, view, onViewChange } = props
  const labels = agentGroupByLabels(t)
  return filterHeaderAction(
    t,
    agentsFilterCount(view),
    [
      [
        {
          id: 'group-by',
          label: t('agents.options.groupBy', 'Group by'),
          value: labels[view.groupBy],
          actions: agentGroupByChoices(props.hosts, view).map((groupBy) => ({
            id: groupBy,
            label: labels[groupBy],
            checked: view.groupBy === groupBy,
            onPress: () => onViewChange({ ...view, groupBy })
          }))
        }
      ],
      [
        {
          id: 'unread-only',
          label: t('agents.options.unreadOnly', 'Unread only'),
          checked: view.unreadOnly,
          onPress: () => onViewChange({ ...view, unreadOnly: !view.unreadOnly })
        },
        {
          id: 'show-workers',
          label: t('agents.options.showWorkers', 'Show worker agents'),
          checked: view.showWorkers,
          onPress: () => onViewChange({ ...view, showWorkers: !view.showWorkers })
        }
      ]
    ],
    () => onViewChange(DEFAULT_AGENT_LIST_VIEW)
  )
}

export function botsFilterHeaderAction(props: {
  t: Translate
  filter: HomeBotsFilter
  onFilterChange: (filter: HomeBotsFilter) => void
}): HomeTabHeaderAction {
  const { t, filter, onFilterChange } = props
  return filterHeaderAction(
    t,
    homeBotsFilterCount(filter),
    [
      [
        {
          id: 'needs-you',
          label: t('home.bots.filterNeedsYou', 'Needs you only'),
          checked: filter.needsYouOnly,
          onPress: () => onFilterChange({ ...filter, needsYouOnly: !filter.needsYouOnly })
        },
        {
          id: 'paused',
          label: t('home.bots.filterPausedLabel', 'Show paused bots'),
          checked: filter.showPaused,
          onPress: () => onFilterChange({ ...filter, showPaused: !filter.showPaused })
        }
      ]
    ],
    () => onFilterChange(DEFAULT_HOME_BOTS_FILTER)
  )
}

/** The Bots tab's +: with one choice it opens it straight away instead of a one-row menu. */
export function botsCreateHeaderActions(
  t: Translate,
  newActions: readonly ActionSheetAction[]
): HomeTabHeaderAction[] {
  const [only] = newActions
  if (newActions.length === 0 || !only) {
    return []
  }
  return newActions.length === 1
    ? [{ id: 'new', icon: Plus, label: only.label, onPress: only.onPress }]
    : [{ id: 'new', icon: Plus, label: t('home.bots.new', 'New bot or group'), menu: [newActions] }]
}
