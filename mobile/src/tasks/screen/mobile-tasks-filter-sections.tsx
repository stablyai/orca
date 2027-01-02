import type { ConnectionPresentationModel } from '../screen-state/use-mobile-tasks-connection-presentation'
import type { ProjectBoardSheetModel } from '../project-board/project-board-sheet-model'
import type { OptionPagerControls } from '../../components/bottom-drawer/BottomDrawer'
import { useMobileTranslation, useMobileUiLocale } from '../../i18n/use-mobile-translation'
import { openExternalLink } from '../../platform/external-links/external-link'
import type { PickerOption } from '../../components/sheets/PickerModal'
import { ListGroup, ListRow, SectionHeader } from '../../components/list/ListGroup'
import { formatList } from '../../i18n/list-format'
import { intlLocaleFor } from '../../i18n/ui-intl-locale'
import { spacing } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import {
  linearFilterOptions,
  linearGroupOptions,
  linearOrderOptions,
  PROJECT_VIEW_DEFAULT_SORT
} from '../task-list/mobile-tasks-options'
import { PROVIDER_LABELS } from '../task-list/mobile-task-view-options'
import type { TaskState } from '../task-list/task-view'
import { cycleMobileTasksGitHubProjectSort } from '../project-board/mobile-tasks-github-project-pickers'
import {
  selectMobileTasksGitLabInboxSource,
  selectMobileTasksLinearFilter,
  selectTaskState,
  toggleTaskSource
} from './mobile-tasks-filter-selection'
import { connectableTaskSources, taskBoards } from './mobile-tasks-filter-sources'
import type { MobileTasksFilterPageKey } from './mobile-tasks-filter-pages'
import { selectGitLabTodoSourceRepo } from '../repositories/hosted-repo-selection'
import { getTaskRepoDetail } from '../repositories/mobile-tasks-repository-presentation'

function optionLabel<T extends string>(options: readonly PickerOption<T>[], value: string): string {
  return options.find((option) => option.value === value)?.label ?? ''
}

// Single-choice rows that apply as they're tapped; the sheet stays open to change more.
function ChoiceSection<T extends string>(props: {
  title: string
  options: readonly PickerOption<T>[]
  selected: string
  onSelect: (value: T) => void
  /** Options whose subtitle carries state, e.g. a project sort's direction. */
  withSubtitles?: boolean
}) {
  const styles = useThemedStyles(stylesSheet)
  return (
    <>
      <SectionHeader title={props.title} />
      <ListGroup style={styles.group}>
        {props.options.map((option) => (
          <ListRow
            key={option.value}
            title={option.label}
            subtitle={props.withSubtitles ? option.subtitle : undefined}
            selected={option.value === props.selected}
            disabled={option.disabled}
            onPress={() => props.onSelect(option.value)}
          />
        ))}
      </ListGroup>
    </>
  )
}

type DrillRow = {
  page: MobileTasksFilterPageKey
  title: string
  value?: string
  onOpen?: () => void
}

function DrillGroup({
  rows,
  pager
}: {
  rows: readonly (DrillRow | false)[]
  pager: OptionPagerControls<MobileTasksFilterPageKey>
}) {
  const styles = useThemedStyles(stylesSheet)
  const shown = rows.filter((row): row is DrillRow => row !== false)
  if (shown.length === 0) {
    return null
  }
  return (
    <ListGroup style={[styles.group, styles.drillGroup]}>
      {shown.map((row) => (
        <ListRow
          key={row.page}
          title={row.title}
          value={row.value}
          navigates
          onPress={() => {
            row.onOpen?.()
            pager.open(row.page)
          }}
        />
      ))}
    </ListGroup>
  )
}

function SourcesSection({
  model,
  pager
}: {
  model: ConnectionPresentationModel
  pager: OptionPagerControls<MobileTasksFilterPageKey>
}) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const intlLocale = intlLocaleFor(useMobileUiLocale())
  const connectable = connectableTaskSources(model)
  return (
    <>
      <SectionHeader title={t('tasks.filterSheet.sources', 'Sources')} />
      <ListGroup style={styles.group}>
        {model.connectedSources
          // Beside others it can still be turned off.
          .filter(
            (source) =>
              source !== 'github' || !model.githubNeedsSetup || model.connectedSources.length > 1
          )
          .map((source) => (
            <ListRow
              key={source}
              title={PROVIDER_LABELS[source]}
              selected={model.shownSources.includes(source)}
              accessibilityRole="checkbox"
              onPress={() => toggleTaskSource(model, source)}
            />
          ))}
        {connectable.length > 0 ? (
          <ListRow
            key="connect"
            title={t('tasks.filterSheet.connectSources', 'Connect {{sources}}', {
              sources: formatList(
                t,
                connectable.map((source) => PROVIDER_LABELS[source]),
                intlLocale,
                { type: 'disjunction' }
              )
            })}
            navigates
            onPress={() => pager.open('connect')}
          />
        ) : null}
      </ListGroup>
    </>
  )
}

/** For you, Issues and Pull requests: which sources, what state, and what narrows them. */
export function TabSections({
  model,
  pager
}: {
  model: ConnectionPresentationModel
  pager: OptionPagerControls<MobileTasksFilterPageKey>
}) {
  const t = useMobileTranslation()
  const { shownSources, tasksView } = model
  const lists = tasksView !== 'for-you'
  const hosted =
    shownSources.includes('github') ||
    shownSources.includes('gitlab') ||
    shownSources.includes('gitea')
  const boards = taskBoards(model)
  const states: PickerOption<TaskState>[] = [
    { value: 'open', label: t('tasks.options.openState', 'Open') },
    ...(tasksView === 'prs'
      ? [{ value: 'merged' as const, label: t('tasks.options.mergedState', 'Merged') }]
      : []),
    { value: 'closed', label: t('tasks.options.closedState', 'Closed') }
  ]
  const inboxRepo = selectGitLabTodoSourceRepo(model.hostedRepos, model.selectedGitLabTodoRepoId)
  return (
    <>
      <SourcesSection model={model} pager={pager} />
      {lists ? (
        <ChoiceSection
          title={t('tasks.filterSheet.show', 'Show')}
          options={states}
          selected={model.taskState}
          onSelect={(state) => selectTaskState(model, state)}
        />
      ) : null}
      <DrillGroup
        pager={pager}
        rows={[
          hosted && {
            page: 'repos',
            title: t('tasks.filterSheet.repositories', 'Repositories'),
            value: model.repoPickerLabel
          },
          tasksView === 'issues' &&
            shownSources.includes('linear') &&
            model.linearTeams.length > 1 && {
              page: 'linearTeams',
              title: t('tasks.filterSheet.linearTeams', 'Linear teams'),
              value: model.linearTeamLabel
            },
          tasksView === 'issues' &&
            shownSources.includes('linear') &&
            model.linearWorkspaces.length > 1 && {
              page: 'linearWorkspace',
              title: t('tasks.filterSheet.linearWorkspace', 'Linear workspace'),
              value: model.linearWorkspaceLabel,
              // Pin the account host the list came from, so the switch reaches the same Linear account.
              onOpen: model.bindLinearAccountHost
            },
          tasksView !== 'prs' &&
            shownSources.includes('jira') &&
            model.jiraConnection.sites.length > 1 && {
              page: 'jiraSite',
              title: t('tasks.filterSheet.jiraSite', 'Jira site'),
              value: model.jiraSiteChipLabel
            },
          tasksView === 'for-you' &&
            shownSources.includes('gitlab') &&
            (model.hostedRepos.length > 1 || model.selectedGitLabTodoRepoId !== null) && {
              page: 'gitlabInbox',
              title: t('tasks.filterSheet.gitlabInbox', 'Inbox source'),
              value:
                inboxRepo?.displayName ??
                t('tasks.filterSheet.gitlabInboxUnavailable', 'Unavailable')
            },
          tasksView === 'issues' &&
            shownSources.includes('github') &&
            model.githubIssueSourceRows.length > 0 && {
              page: 'issueSource',
              title: t('tasks.filterSheet.issueSource', 'Issue source'),
              value: model.githubIssueSourceLabel
            },
          lists && {
            page: 'sort',
            title: t('tasks.filterSheet.sort', 'Sort'),
            value: model.sortLabel
          },
          boards.length > 0 && {
            page: 'boards',
            title: t('tasks.filterSheet.boards', 'Boards'),
            value: boards.map(({ label }) => label).join(', ')
          }
        ]}
      />
    </>
  )
}

export function GitHubProjectSections({
  model,
  pager
}: {
  model: ProjectBoardSheetModel
  pager: OptionPagerControls<MobileTasksFilterPageKey>
}) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const { activeGitHubProjectView, githubProjectTable, selectedGitHubProjectViewUrl } = model
  return (
    <>
      <DrillGroup
        pager={pager}
        rows={[
          {
            page: 'project',
            title: t('tasks.filterSheet.project', 'Project'),
            value: model.activeProjectLabel
          },
          (githubProjectTable !== null || activeGitHubProjectView !== null) && {
            page: 'projectView',
            title: t('tasks.filterSheet.view', 'View'),
            value: activeGitHubProjectView?.name
          },
          model.githubProjectAvailableSummaryFields.length > 0 && {
            page: 'projectFields',
            title: t('tasks.filterSheet.fields', 'Fields'),
            value: model.githubProjectFieldsLabel
          }
        ]}
      />
      {githubProjectTable ? (
        <ChoiceSection
          title={t('tasks.filterSheet.sort', 'Sort')}
          options={model.githubProjectSortOptions}
          withSubtitles
          selected={model.githubProjectSortOverride?.fieldId ?? PROJECT_VIEW_DEFAULT_SORT}
          onSelect={(fieldId) => cycleMobileTasksGitHubProjectSort(model, fieldId)}
        />
      ) : null}
      {selectedGitHubProjectViewUrl ? (
        <ListGroup style={styles.group}>
          <ListRow
            title={t('tasks.githubViewControls.openView', 'Open view in GitHub')}
            accent
            onPress={() => void openExternalLink(selectedGitHubProjectViewUrl)}
          />
        </ListGroup>
      ) : null}
    </>
  )
}

export function GitLabInboxSourceChoices({ model }: { model: ConnectionPresentationModel }) {
  const t = useMobileTranslation()
  const { hostedRepos, repoHostLabels, selectedGitLabTodoRepoId } = model
  const defaultRepo = selectGitLabTodoSourceRepo(hostedRepos, null)
  return (
    <ChoiceSection
      title={t('tasks.filterSheet.gitlabInboxScope', 'All todos for the selected account')}
      options={[
        {
          value: '',
          label: t('tasks.filterSheet.gitlabInboxDefault', 'Default checkout'),
          subtitle: defaultRepo?.displayName
        },
        ...hostedRepos.map((repo) => ({
          value: repo.id,
          label: repo.displayName,
          subtitle: getTaskRepoDetail(repo, repoHostLabels)
        }))
      ]}
      selected={selectedGitLabTodoRepoId ?? ''}
      withSubtitles
      onSelect={(key) => selectMobileTasksGitLabInboxSource(model, key || null)}
    />
  )
}

export function LinearSections({
  model,
  pager
}: {
  model: ConnectionPresentationModel
  pager: OptionPagerControls<MobileTasksFilterPageKey>
}) {
  const t = useMobileTranslation()
  return (
    <>
      <ChoiceSection
        title={t('tasks.filterSheet.which', 'Which')}
        options={linearFilterOptions(t)}
        selected={model.linearFilter}
        onSelect={(filter) => selectMobileTasksLinearFilter(model, filter)}
      />
      <DrillGroup
        pager={pager}
        rows={[
          {
            page: 'linearTeams',
            title: t('tasks.filterSheet.teams', 'Teams'),
            value: model.linearTeamLabel
          },
          model.linearWorkspaces.length > 1 && {
            page: 'linearWorkspace',
            title: t('tasks.filterSheet.workspace', 'Workspace'),
            value: model.linearWorkspaceLabel,
            // Pin the account host the list came from, so the switch reaches the same Linear account.
            onOpen: model.bindLinearAccountHost
          }
        ]}
      />
      <DrillGroup
        pager={pager}
        rows={[
          {
            page: 'linearGroup',
            title: t('tasks.filterSheet.groupBy', 'Group by'),
            value: optionLabel(linearGroupOptions(t), model.linearGroupBy)
          },
          {
            page: 'linearOrder',
            title: t('tasks.filterSheet.orderBy', 'Order by'),
            value: optionLabel(linearOrderOptions(t), model.linearOrderBy)
          },
          { page: 'linearDisplay', title: t('tasks.filterSheet.showOnRows', 'Show on rows') }
        ]}
      />
    </>
  )
}

const stylesSheet = themedStyleSheet(() => ({
  group: { marginBottom: spacing.md },
  drillGroup: { marginTop: spacing.xs }
}))
