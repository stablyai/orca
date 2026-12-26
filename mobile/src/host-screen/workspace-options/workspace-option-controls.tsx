import { ProjectOrderEditor } from './ProjectOrderEditor'
import { useState, type ComponentType } from 'react'
import { View } from 'react-native'
import { MobileSearchField } from '../../components/controls/MobileSearchField'
import { MobileSegmentedControl } from '../../components/controls/MobileSegmentedControl'
import * as viewOptions from '../../../../src/shared/workspace-view/workspace-view-options'
import type {
  WorkspaceViewChoice,
  WorkspaceViewOptionKey
} from '../../../../src/shared/workspace-view/workspace-view-options'
import type { WorktreeCardProperty } from '../../../../src/shared/ui-chrome/ui-chrome-types'
import {
  includesComposedSearchText,
  toComposedSearchQuery
} from '../../../../src/shared/quick-open/quick-open-path-search'
import { hostScreenStylesSheet } from '../host-screen-styles'
import { withoutPhoneHiddenProperties } from './phone-card-property-choices'
import type { WorkspaceOptionsModel } from './workspace-options-model'
import {
  sortByChoices,
  projectOrderChoices,
  cardLayoutChoices,
  activityLayoutChoices,
  cardPropertyChoices,
  cardDisplayChoices
} from './workspace-option-controls-copy'
import { ListGroup, SectionHeader } from '../../components/list/ListGroup'
import { CheckRow, ChoiceRows, SwitchRow } from './workspace-option-rows'
import { choiceLabel, summarizeChecklist } from './workspace-option-values'
import type { Translate } from '../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useThemedStyles } from '../../theme/themed-styles'

export type WorkspaceOptionProps = {
  model: WorkspaceOptionsModel
  label: string
}

// Inline options render on the main sheet, framed inside the card when requested; others show a value and open a page.
export type WorkspaceOptionControl =
  | { kind: 'inline'; framed: boolean; Row: ComponentType<WorkspaceOptionProps> }
  | {
      kind: 'page'
      value: (props: WorkspaceOptionProps, t: Translate) => string
      Page: ComponentType<WorkspaceOptionProps>
    }

function checklistValue(
  checkedLabels: readonly string[],
  total: number,
  allLabel: string,
  t: Translate
): string {
  const count = checkedLabels.length
  const summary = summarizeChecklist(checkedLabels, total, allLabel, t)
  return count === 0 && count < total
    ? t('hostScreen.workspaceOptionControls.none', 'None')
    : count > 1 && count < total
      ? t('hostScreen.workspaceOptionControls.selectedCount', '{{count}} of {{total}}', {
          count,
          total
        })
      : summary
}

function hostsValue({ model }: WorkspaceOptionProps, t: Translate): string {
  const { hosts, visible } = model.hostFilter
  const checked = visible ? hosts.filter(model.hostFilter.checked) : hosts
  return checklistValue(
    checked.map((host) => host.label),
    hosts.length,
    t('hostScreen.workspaceOptionControls.allHosts', 'All hosts'),
    t
  )
}

function HostsPage({ model }: WorkspaceOptionProps) {
  const styles = useThemedStyles(hostScreenStylesSheet)
  const t = useMobileTranslation()
  const filter = model.hostFilter
  return (
    <ListGroup style={styles.optionGroup}>
      <CheckRow
        key="all"
        label={t('hostScreen.workspaceOptionControls.allHosts', 'All hosts')}
        checked={!filter.visible}
        onPress={filter.toggleAll}
      />
      {filter.hosts.map((host) => {
        const toggle = filter.toggle(host)
        return (
          <CheckRow
            key={host.id}
            label={host.label}
            checked={filter.visible !== null && filter.checked(host)}
            disabled={toggle === undefined}
            onPress={() => toggle?.()}
          />
        )
      })}
    </ListGroup>
  )
}

function projectsValue({ model }: WorkspaceOptionProps, t: Translate): string {
  const repos = model.uniqueRepos
  const selected = model.view.filters.filterRepoIds
  const checked = selected.length === 0 ? repos : repos.filter((repo) => selected.includes(repo.id))
  return checklistValue(
    checked.map((repo) => repo.name),
    repos.length,
    t('hostScreen.workspaceOptionControls.allProjects', 'All projects'),
    t
  )
}

function ProjectsPage({ model }: WorkspaceOptionProps) {
  const styles = useThemedStyles(hostScreenStylesSheet)
  const t = useMobileTranslation()
  const { settings } = model
  const [query, setQuery] = useState('')
  const needle = toComposedSearchQuery(query.trim())
  const selected = model.view.filters.filterRepoIds
  const repos = model.uniqueRepos.filter(
    (repo) => !needle.lower || includesComposedSearchText(repo.name.toLowerCase(), needle)
  )
  return (
    <>
      <View style={styles.optionSearch}>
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
      <ListGroup style={styles.optionGroup}>
        <CheckRow
          key="all"
          label={t('hostScreen.workspaceOptionControls.allProjects', 'All projects')}
          checked={selected.length === 0}
          onPress={() => settings.setFilter('filterRepoIds', [])}
        />
        {repos.map((repo) => (
          <CheckRow
            key={repo.key}
            label={repo.name}
            checked={selected.includes(repo.id)}
            onPress={() => settings.toggleRepoFilter(repo.id)}
            leading={<View style={[styles.filterRepoDot, { backgroundColor: repo.color }]} />}
          />
        ))}
      </ListGroup>
    </>
  )
}

function choicePage<Id extends string>(
  choices: (t: Translate) => readonly WorkspaceViewChoice<Id>[],
  selected: (model: WorkspaceOptionsModel) => Id,
  onSelect: (model: WorkspaceOptionsModel) => (id: Id) => void
): Extract<WorkspaceOptionControl, { kind: 'page' }> {
  return {
    kind: 'page',
    value: ({ model }, t) => choiceLabel(choices(t), selected(model)),
    Page: function ChoicePage({ model }) {
      const t = useMobileTranslation()
      return (
        <ChoiceRows choices={choices(t)} selected={selected(model)} onSelect={onSelect(model)} />
      )
    }
  }
}

function CardPropertyRows(props: {
  model: WorkspaceOptionsModel
  choices: readonly WorkspaceViewChoice<WorktreeCardProperty>[]
}) {
  const styles = useThemedStyles(hostScreenStylesSheet)
  const { settings, view } = props.model
  return (
    <ListGroup style={styles.optionGroup}>
      {props.choices.map((choice) => (
        <CheckRow
          key={choice.id}
          label={choice.label}
          checked={view.worktreeCardProperties.includes(choice.id)}
          onPress={() => settings.toggleCardProperty(choice.id)}
        />
      ))}
    </ListGroup>
  )
}

function showPropertiesValue({ model }: WorkspaceOptionProps, t: Translate): string {
  const value = viewOptions.getWorkspaceCardPropertiesValue(
    withoutPhoneHiddenProperties(model.view.worktreeCardProperties),
    model.view.compactWorktreeCards
  )
  return value === 'hover'
    ? t('hostScreen.workspaceOptionControls.hover', 'Hover')
    : value === null
      ? ''
      : String(value)
}

function propertiesPage(
  choices: (
    model: WorkspaceOptionsModel,
    t: Translate
  ) => readonly WorkspaceViewChoice<WorktreeCardProperty>[],
  options: {
    value: (props: WorkspaceOptionProps, t: Translate) => string
    withAgentLayout: boolean
  }
): Extract<WorkspaceOptionControl, { kind: 'page' }> {
  const { withAgentLayout } = options
  return {
    kind: 'page',
    value: options.value,
    Page: function PropertiesPage({ model }) {
      const styles = useThemedStyles(hostScreenStylesSheet)
      const t = useMobileTranslation()
      return (
        <>
          <CardPropertyRows model={model} choices={choices(model, t)} />
          {withAgentLayout && (
            <>
              <SectionHeader
                title={t(
                  'hostScreen.workspaceOptionControls.agentActivityLayout',
                  'Agent activity layout'
                )}
              />
              <MobileSegmentedControl
                segments={activityLayoutChoices(t).map(({ id, label }) => ({
                  value: id,
                  label
                }))}
                selected={model.view.agentActivityDisplayMode}
                onSelect={model.settings.setAgentActivityDisplayMode}
                fill
                onSheet
                style={styles.optionSegmented}
              />
            </>
          )}
        </>
      )
    }
  }
}

function filterSwitch(
  key: Extract<WorkspaceViewOptionKey, `hide${string}` | `always${string}`>
): WorkspaceOptionControl {
  const isExemption = key === 'alwaysShowDefaultBranchWorkspace'
  return {
    kind: 'inline',
    framed: true,
    Row: function FilterSwitch({ model, label }: WorkspaceOptionProps) {
      const value = model.view.filters[key]
      // The exemption's absence means on (#8873), so only an explicit false reads as off. The hide
      // filters read as what they show: on unless that kind is hidden.
      const on = isExemption ? value !== false : value !== true
      return (
        <SwitchRow
          label={label}
          value={on}
          indent={isExemption}
          onChange={(next) => model.settings.setFilter(key, isExemption ? next : !next)}
        />
      )
    }
  }
}

export const WORKSPACE_OPTION_CONTROLS: Record<WorkspaceViewOptionKey, WorkspaceOptionControl> = {
  hosts: { kind: 'page', value: hostsValue, Page: HostsPage },
  projects: { kind: 'page', value: projectsValue, Page: ProjectsPage },
  groupBy: {
    kind: 'page',
    value: ({ model }, t) => choiceLabel(model.groupBy.choices(t), model.groupBy.selected),
    Page: function GroupByPage({ model }) {
      const t = useMobileTranslation()
      return (
        <ChoiceRows
          choices={model.groupBy.choices(t)}
          selected={model.groupBy.selected}
          onSelect={model.groupBy.onSelect}
        />
      )
    }
  },
  sortBy: choicePage(
    sortByChoices,
    (model) => model.view.sortBy,
    (model) => model.settings.handleSortChange
  ),
  projectOrderBy: {
    kind: 'page',
    value: ({ model }, t) => choiceLabel(projectOrderChoices(t), model.projectOrderBy),
    Page: function ProjectOrderPage({ model }) {
      const t = useMobileTranslation()
      return (
        <>
          <ChoiceRows
            choices={projectOrderChoices(t)}
            selected={model.projectOrderBy}
            onSelect={model.settings.setProjectOrderBy}
          />
          {model.projectOrderBy === 'manual' &&
            model.groupBy.selected === 'repo' &&
            model.orderHosts.map((host) => <ProjectOrderEditor key={host.hostId} host={host} />)}
        </>
      )
    }
  },
  cardLayout: choicePage(
    cardLayoutChoices,
    (model) => (model.view.compactWorktreeCards ? 'compact' : 'detailed'),
    (model) => model.settings.setCardLayout
  ),
  cardProperties: propertiesPage((_model, t) => cardPropertyChoices(t), {
    value: showPropertiesValue,
    withAgentLayout: true
  }),
  cardDisplay: propertiesPage(cardDisplayChoices, { value: () => '', withAgentLayout: false }),
  hideSleepingWorkspaces: filterSwitch('hideSleepingWorkspaces'),
  alwaysShowDefaultBranchWorkspace: filterSwitch('alwaysShowDefaultBranchWorkspace'),
  hideDefaultBranchWorkspace: filterSwitch('hideDefaultBranchWorkspace'),
  hideAutomationGeneratedWorkspaces: filterSwitch('hideAutomationGeneratedWorkspaces'),
  hideCliCreatedWorkspaces: filterSwitch('hideCliCreatedWorkspaces'),
  hideWorkspacesFromOtherDevices: filterSwitch('hideWorkspacesFromOtherDevices'),
  hideDetachedHeadWorkspaces: filterSwitch('hideDetachedHeadWorkspaces')
}
