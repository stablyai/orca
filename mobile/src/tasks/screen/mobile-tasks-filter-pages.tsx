import type { ConnectionPresentationModel } from '../screen-state/use-mobile-tasks-connection-presentation'
import type { ProjectBoard } from '../project-board/use-project-board'
import type { ProjectBoardSheetModel } from '../project-board/project-board-sheet-model'
import type { Translate } from '../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useEffect, type ComponentProps, type ReactNode } from 'react'
import { View } from 'react-native'
import { spacing } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import type { PickerOption } from '../../components/sheets/PickerModal'
import { RouteOfflineBanner } from '../../components/host-connection/RouteOfflineBanner'
import { SheetHeader } from '../../components/nav-bar/SheetHeader'
import { ListGroup, ListRow, SectionHeader } from '../../components/list/ListGroup'
import {
  linearDisplayOptions,
  linearGroupOptions,
  linearOrderOptions,
  sortOptions
} from '../task-list/mobile-tasks-options'
import {
  getSelectedTaskRepoOrganization,
  getTaskRepoOrganizations
} from '../../../../src/shared/work-items/task-repo-organizations'
import {
  repositoryCount,
  getTaskRepoDetail
} from '../repositories/mobile-tasks-repository-presentation'
import { gitHubOriginSource, issueSourceSlug } from '../item-detail/mobile-tasks-reviewer-linear'
import {
  renderMobileTasksGitHubProjectPickerBody,
  selectMobileTasksGitHubProjectView
} from '../project-board/mobile-tasks-github-project-pickers'
import {
  openTaskBoard,
  selectMobileTasksJiraSite,
  selectMobileTasksLinearWorkspace
} from './mobile-tasks-filter-selection'
import { taskBoards } from './mobile-tasks-filter-sources'
import { ConnectSourcePage } from './mobile-tasks-connect-source-page'
import { GitLabInboxSourceChoices } from './mobile-tasks-filter-sections'

export type MobileTasksFilterPageKey =
  | 'connect'
  | 'boards'
  | 'repos'
  | 'gitlabInbox'
  | 'sort'
  | 'issueSource'
  | 'project'
  | 'projectView'
  | 'projectFields'
  | 'linearTeams'
  | 'linearWorkspace'
  | 'linearGroup'
  | 'linearOrder'
  | 'linearDisplay'
  | 'jiraSite'

function pageTitle(page: MobileTasksFilterPageKey, t: Translate): string {
  switch (page) {
    case 'connect':
      return t('tasks.filterSheet.connect', 'Connect a source')
    case 'boards':
      return t('tasks.filterSheet.boards', 'Boards')
    case 'repos':
      return t('tasks.filterSheet.repositories', 'Repositories')
    case 'gitlabInbox':
      return t('tasks.filterSheet.gitlabInbox', 'Inbox source')
    case 'sort':
      return t('tasks.filterSheet.sort', 'Sort')
    case 'issueSource':
      return t('tasks.filterSheet.issueSource', 'Issue source')
    case 'project':
      return t('tasks.filterSheet.project', 'Project')
    case 'projectView':
      return t('tasks.filterSheet.view', 'View')
    case 'projectFields':
      return t('tasks.filterSheet.fields', 'Fields')
    case 'linearTeams':
      return t('tasks.filterSheet.teams', 'Teams')
    case 'linearWorkspace':
      return t('tasks.filterSheet.workspace', 'Workspace')
    case 'linearGroup':
      return t('tasks.filterSheet.groupBy', 'Group by')
    case 'linearOrder':
      return t('tasks.filterSheet.orderBy', 'Order by')
    case 'linearDisplay':
      return t('tasks.filterSheet.showOnRows', 'Show on rows')
    case 'jiraSite':
      return t('tasks.filterSheet.site', 'Site')
  }
}

function ChoiceRows<T extends string>(props: {
  options: readonly PickerOption<T>[]
  selected: string
  onSelect: (value: T) => void
}) {
  const styles = useThemedStyles(stylesSheet)
  return (
    <ListGroup style={styles.group}>
      {props.options.map((option) => (
        <ListRow
          key={option.value}
          title={option.label}
          selected={option.value === props.selected}
          disabled={option.disabled}
          onPress={() => props.onSelect(option.value)}
        />
      ))}
    </ListGroup>
  )
}

type CheckRow = { key: string; title: string; subtitle?: string; checked: boolean }

function CheckRows(props: { rows: readonly CheckRow[]; onToggle: (key: string) => void }) {
  const styles = useThemedStyles(stylesSheet)
  return (
    <ListGroup style={styles.group}>
      {props.rows.map((row) => (
        <ListRow
          key={row.key}
          title={row.title}
          subtitle={row.subtitle}
          selected={row.checked}
          accessibilityRole="checkbox"
          onPress={() => props.onToggle(row.key)}
        />
      ))}
    </ListGroup>
  )
}

const ALL_KEY = ''

function ReposPage({ model }: { model: ConnectionPresentationModel }) {
  const t = useMobileTranslation()
  const { hostedRepos, effectiveRepoIds, repoHostLabels } = model
  const all = effectiveRepoIds.size === 0 || effectiveRepoIds.size === hostedRepos.length
  const organizations = getTaskRepoOrganizations(hostedRepos)
  const selectedOrganization = getSelectedTaskRepoOrganization(organizations, effectiveRepoIds)
  const select = (selection: Set<string>) => {
    model.setSelectedRepoIds(selection)
    model.persistRepoSelection(selection, hostedRepos)
  }
  const allRow = {
    key: ALL_KEY,
    title: t('tasks.providerPickers.allRepositories', 'All repositories'),
    subtitle: repositoryCount(hostedRepos.length, t),
    checked: all
  }
  const repoRows = hostedRepos.map((repo) => ({
    key: repo.id,
    title: repo.displayName,
    subtitle: getTaskRepoDetail(repo, repoHostLabels),
    checked: !all && effectiveRepoIds.has(repo.id)
  }))
  const toggleRepo = (key: string) =>
    key === ALL_KEY ? select(new Set()) : model.toggleRepoSelection(key)
  if (organizations.length === 0) {
    return <CheckRows rows={[allRow, ...repoRows]} onToggle={toggleRepo} />
  }
  return (
    <>
      <CheckRows rows={[allRow]} onToggle={toggleRepo} />
      <SectionHeader title={t('tasks.filterSheet.organizations', 'Organizations')} />
      <CheckRows
        rows={organizations.map(({ key, label, repos }) => ({
          key,
          title: label,
          subtitle: repositoryCount(repos.length, t),
          checked: key === selectedOrganization?.key
        }))}
        onToggle={(key) => {
          const picked = organizations.find((organization) => organization.key === key)
          const clear = !picked || key === selectedOrganization?.key
          select(new Set(clear ? [] : picked.repos.map((repo) => repo.id)))
        }}
      />
      <SectionHeader title={t('tasks.filterSheet.repositories', 'Repositories')} />
      <CheckRows rows={repoRows} onToggle={toggleRepo} />
    </>
  )
}

function IssueSourcePage({ model }: { model: ConnectionPresentationModel }) {
  const t = useMobileTranslation()
  return (
    <>
      {model.githubIssueSourceRows.map(({ repo, sources }, index) => (
        <View key={repo.id}>
          <SectionHeader title={repo.displayName} first={index === 0} />
          <ChoiceRows
            options={[
              {
                value: 'upstream' as const,
                label: t('tasks.providerPickers.upstreamSource', 'Upstream · {{slug}}', {
                  slug: issueSourceSlug(t, sources.upstreamCandidate)
                })
              },
              {
                value: 'origin' as const,
                label: t('tasks.providerPickers.originSource', 'Origin · {{slug}}', {
                  slug: issueSourceSlug(t, gitHubOriginSource(sources))
                })
              }
            ]}
            selected={repo.issueSourcePreference === 'origin' ? 'origin' : 'upstream'}
            onSelect={(preference) => void model.setGitHubIssueSourcePreference(repo, preference)}
          />
        </View>
      ))}
    </>
  )
}

function LinearTeamsPage({ model }: { model: ConnectionPresentationModel }) {
  const t = useMobileTranslation()
  const { linearTeams, persistLinearTeamSelection, selectedLinearTeamIds } = model
  const count = linearTeams.length
  const all = selectedLinearTeamIds.size === 0 || selectedLinearTeamIds.size === count
  return (
    <CheckRows
      rows={[
        {
          key: ALL_KEY,
          title: t('tasks.filterPickers.allTeams', 'All teams'),
          subtitle:
            count === 1
              ? t('tasks.filterPickers.teams_one', '{{count}} team', { count })
              : t('tasks.filterPickers.teams_other', '{{count}} teams', { count }),
          checked: all
        },
        ...linearTeams.map((team) => ({
          key: team.id,
          title: team.name,
          subtitle: team.workspaceName ?? team.key,
          checked: !all && selectedLinearTeamIds.has(team.id)
        }))
      ]}
      onToggle={(key) => {
        const allTeams = new Set(linearTeams.map((team) => team.id))
        let next = key === ALL_KEY ? allTeams : new Set(all ? [] : selectedLinearTeamIds)
        if (key !== ALL_KEY) {
          if (next.has(key)) {
            next.delete(key)
          } else {
            next.add(key)
          }
          // Nothing ticked, or every team ticked, both mean all teams.
          if (next.size === 0 || next.size === count) {
            next = allTeams
          }
        }
        model.setSelectedLinearTeamIds(next)
        persistLinearTeamSelection(next, linearTeams)
      }}
    />
  )
}

function ProjectPage({
  model
}: {
  model: ProjectBoardSheetModel & Pick<ConnectionPresentationModel, 'setShowFilterSheet'>
}) {
  const styles = useThemedStyles(stylesSheet)
  const { cancelGitHubProjectAdd, loadGitHubProjects, setShowFilterSheet } = model
  // The catalog loads only while a picker is open; this page is that picker inside the sheet.
  useEffect(() => {
    void loadGitHubProjects()
    return cancelGitHubProjectAdd
  }, [cancelGitHubProjectAdd, loadGitHubProjects])
  return (
    <View style={styles.body}>
      {/* Picking commits the view; the sheet closes so a view choice it asks for shows. */}
      {renderMobileTasksGitHubProjectPickerBody(model, () => setShowFilterSheet(false))}
    </View>
  )
}

function toggleLinearDisplayProperty(model: ConnectionPresentationModel, key: string) {
  const property = linearDisplayOptions(model.t).find((option) => option.value === key)?.value
  if (!property) {
    return
  }
  if (property === 'team') {
    model.setLinearTeamPropertyTouched(true)
  }
  model.setLinearDisplayProperties((current) => {
    const next = new Set(current)
    if (next.has(property)) {
      next.delete(property)
    } else {
      next.add(property)
    }
    return next
  })
}

function FilterPageBody({
  model,
  page
}: {
  model: ConnectionPresentationModel & ProjectBoard
  page: MobileTasksFilterPageKey
}) {
  const t = useMobileTranslation()
  switch (page) {
    case 'connect':
      return <ConnectSourcePage model={model} />
    case 'boards':
      return (
        <ChoiceRows
          options={taskBoards(model)}
          selected={model.tasksView === 'board' ? model.provider : ''}
          onSelect={(board) => {
            openTaskBoard(model, board)
            model.setShowFilterSheet(false)
          }}
        />
      )
    case 'repos':
      return <ReposPage model={model} />
    case 'gitlabInbox':
      return <GitLabInboxSourceChoices model={model} />
    case 'sort':
      return (
        <ChoiceRows
          options={sortOptions(t)}
          selected={model.taskSort}
          onSelect={model.setTaskSort}
        />
      )
    case 'issueSource':
      return <IssueSourcePage model={model} />
    case 'project':
      return <ProjectPage model={model} />
    case 'projectView':
      return (
        <ChoiceRows
          options={model.githubProjectViewOptions}
          selected={model.activeGitHubProjectViewId ?? ''}
          onSelect={(viewId) => selectMobileTasksGitHubProjectView(model, viewId)}
        />
      )
    case 'projectFields':
      return (
        <CheckRows
          rows={model.githubProjectAvailableSummaryFields.map((field) => ({
            key: field.id,
            title: field.name,
            checked: !model.githubProjectHiddenFieldIds.has(field.id)
          }))}
          onToggle={model.toggleGitHubProjectFieldVisibility}
        />
      )
    case 'linearTeams':
      return <LinearTeamsPage model={model} />
    case 'linearWorkspace':
      return (
        <ChoiceRows
          options={model.linearWorkspaceOptions}
          selected={model.selectedLinearWorkspaceId ?? ''}
          onSelect={(workspaceId) => selectMobileTasksLinearWorkspace(model, workspaceId)}
        />
      )
    case 'linearGroup':
      return (
        <ChoiceRows
          options={linearGroupOptions(t)}
          selected={model.linearGroupBy}
          onSelect={model.setLinearGroupBy}
        />
      )
    case 'linearOrder':
      return (
        <ChoiceRows
          options={linearOrderOptions(t)}
          selected={model.linearOrderBy}
          onSelect={model.setLinearOrderBy}
        />
      )
    case 'linearDisplay':
      return (
        <CheckRows
          rows={linearDisplayOptions(t).map((property) => ({
            key: property.value,
            title: property.label,
            checked: model.effectiveLinearDisplayProperties.has(property.value)
          }))}
          onToggle={(key) => toggleLinearDisplayProperty(model, key)}
        />
      )
    case 'jiraSite':
      return (
        <ChoiceRows
          options={model.jiraSiteOptions}
          selected={model.jiraConnection.selection ?? ''}
          onSelect={(siteId) => selectMobileTasksJiraSite(model, siteId)}
        />
      )
  }
}

/** A choice made while the computer is away would be undone by its answer, so the rows wait for it. */
export function FilterRows({
  model,
  children
}: {
  model: Pick<ConnectionPresentationModel, 'taskUiReady'>
  children: ReactNode
}) {
  return (
    <>
      <RouteOfflineBanner />
      <View pointerEvents={model.taskUiReady ? 'auto' : 'none'}>{children}</View>
    </>
  )
}

/** One picker pushed inside the Filter sheet, with Back to the sheet and its Done. */
export function MobileTasksFilterPage({
  model,
  page,
  onBack,
  done
}: {
  model: ConnectionPresentationModel & ProjectBoard
  page: MobileTasksFilterPageKey
  onBack: () => void
  done: NonNullable<ComponentProps<typeof SheetHeader>['trailing']>
}) {
  const t = useMobileTranslation()
  return (
    <>
      <SheetHeader
        title={pageTitle(page, t)}
        onBack={{
          label: t('tasks.filterSheet.backToFilter', 'Back to Filter'),
          onPress: onBack
        }}
        trailing={done}
      />
      <FilterRows model={model}>
        <FilterPageBody model={model} page={page} />
      </FilterRows>
    </>
  )
}

const stylesSheet = themedStyleSheet(() => ({
  group: { marginBottom: spacing.md },
  body: { gap: spacing.sm }
}))
