import { projectContentField } from '../../../../src/shared/github/projects/project-content-field'
import { githubProjectOptionHex } from '../../../../src/shared/github/projects/project-option-colors'
import { EMPTY_PROJECT_GROUP_KEY } from '../../../../src/shared/github/projects/project-group-sort'
import type { ConnectionPresentationModel } from '../screen-state/use-mobile-tasks-connection-presentation'
import type { ProjectBoard } from './use-project-board'
import type { ProjectBoardSheetModel } from './project-board-sheet-model'
import { View, Text, Pressable, FlatList, Platform } from 'react-native'
import { RefreshControl } from '../../components/list/RefreshControl'
import { spacing, type MobileColorScheme, pressedStyle } from '../../theme/mobile-theme'
import { ChevronDown, Inbox } from 'lucide-react-native'
import { TaskProviderLogo } from '../../components/icons/TaskProviderLogo'

import {
  MobileLoadErrorState,
  MobileNoMatchState,
  MobileStateView
} from '../../components/feedback/MobileStateView'
import { clearMobileTasksSearch } from '../screen/mobile-tasks-search-control'
import {
  projectFieldColorValues,
  projectFieldDisplayLabel,
  projectGroupMeta
} from './mobile-tasks-project-fields'
import { projectRowStatusLabel } from '../item-detail/mobile-tasks-item-mapping'
import { useTaskAge } from '../item-detail/use-task-age'
import { getRepoBadgeColor } from '../repositories/mobile-tasks-repository-presentation'
import type { GitHubProjectField, GitHubProjectRow } from '../mobile-tasks-view-state-types'

function isProjectFieldEmpty(row: GitHubProjectRow, field: GitHubProjectField): boolean {
  const contentValue = projectContentField(row.content, field.dataType)
  if (contentValue !== undefined) {
    return contentValue === null
  }
  switch (field.dataType) {
    case 'ASSIGNEES':
      return row.content.assignees.map((user) => user.login).join(', ') === ''
    case 'LABELS':
      return row.content.labels.map((label) => label.name).join(', ') === ''
    case 'ISSUE_TYPE':
      return row.content.issueType?.name == null
    case 'TITLE':
      return false
  }
  const value = row.fieldValuesByFieldId?.[field.id]
  if (!value) {
    return true
  }
  switch (value.kind) {
    case 'text':
      return !value.text
    case 'labels':
      return value.labels.map((label) => label.name).join(', ') === ''
    case 'users':
      return value.users.map((user) => user.login).join(', ') === ''
    case 'date':
    case 'iteration':
    case 'number':
    case 'single-select':
      return false
  }
}

export function renderMobileTasksGitHubProjectList(
  model: ConnectionPresentationModel & ProjectBoard,
  openRow: (row: GitHubProjectRow) => void,
  colorScheme: MobileColorScheme,
  bottomBarHeight: number
) {
  const {
    colors,
    styles,
    t,
    activeGitHubProject,
    githubProjectError,
    githubProjectListEntries,
    githubProjectLoading,
    githubProjectRefreshing,
    githubProjectRepoSlugReady,
    githubProjectTable,
    hasSearch,
    insets,
    refreshGitHubProject,
    setCollapsedGitHubProjectGroups,
    setShowGitHubProjectPicker,
    taskUiReady,
    visibleGitHubProjectRows
  } = model
  // Shared grouping words the empty bucket in English; name it here, as the desktop header does.
  const groupFieldName = githubProjectTable?.selectedView.groupByFields?.[0]?.name ?? ''
  // A pull holds its spinner over the table it refreshes.
  const keepsTable = githubProjectRefreshing && githubProjectTable !== null
  return githubProjectLoading && !keepsTable ? (
    <MobileStateView
      loading
      title={t('tasks.githubProjectList.loading', 'Loading project…')}
      bottomInset={bottomBarHeight}
    />
  ) : !activeGitHubProject ? (
    <View style={[styles.centered, { paddingBottom: bottomBarHeight }]}>
      <Text style={githubProjectError ? styles.detailError : styles.emptyText}>
        {githubProjectError ||
          t('tasks.githubProjectList.chooseProject', 'Choose a GitHub project')}
      </Text>
      <Pressable
        style={({ pressed }) => [
          styles.targetButton,
          styles.centerActionButton,
          pressed && pressedStyle
        ]}
        disabled={!taskUiReady}
        onPress={() => {
          if (!taskUiReady) {
            return
          }
          setShowGitHubProjectPicker(true)
        }}
      >
        <Text style={styles.targetButtonText}>
          {t('tasks.githubProjectList.browseProjects', 'Browse projects')}
        </Text>
      </Pressable>
    </View>
  ) : githubProjectError ? (
    <MobileLoadErrorState
      error={githubProjectError}
      onRetry={() => void refreshGitHubProject()}
      bottomInset={bottomBarHeight}
    />
  ) : githubProjectTable && !githubProjectRepoSlugReady && !keepsTable ? (
    <MobileStateView
      loading
      title={t('tasks.githubProjectList.loading', 'Loading project…')}
      bottomInset={bottomBarHeight}
    />
  ) : (!githubProjectTable || visibleGitHubProjectRows.length === 0) && hasSearch ? (
    <MobileNoMatchState
      message={t('tasks.githubProjectList.noMatches', 'No project items match.')}
      onClear={() => clearMobileTasksSearch(model)}
      bottomInset={bottomBarHeight}
    />
  ) : !githubProjectTable || visibleGitHubProjectRows.length === 0 ? (
    <MobileStateView
      icon={Inbox}
      title={t('tasks.githubProjectList.noItems', 'No project items')}
      bottomInset={bottomBarHeight}
    />
  ) : (
    <FlatList
      data={githubProjectListEntries}
      extraData={colorScheme}
      keyExtractor={(entry) => (entry.type === 'group' ? `group:${entry.group.key}` : entry.row.id)}
      ItemSeparatorComponent={() => <View style={styles.separator} />}
      contentContainerStyle={[
        styles.list,
        { paddingBottom: spacing.lg + Math.max(insets.bottom, bottomBarHeight) }
      ]}
      refreshControl={
        <RefreshControl refreshing={githubProjectLoading} onRefresh={refreshGitHubProject} />
      }
      renderItem={({ item: entry }) => {
        if (entry.type === 'group') {
          return (
            <Pressable
              style={({ pressed }) => [styles.projectGroupHeader, pressed && pressedStyle]}
              onPress={() =>
                setCollapsedGitHubProjectGroups((current) => {
                  const next = new Set(current)
                  if (next.has(entry.group.key)) {
                    next.delete(entry.group.key)
                  } else {
                    next.add(entry.group.key)
                  }
                  return next
                })
              }
            >
              <Text style={styles.projectGroupTitle} numberOfLines={1}>
                {entry.group.key === EMPTY_PROJECT_GROUP_KEY
                  ? t('tasks.githubProjectList.noField', 'No {{field}}', { field: groupFieldName })
                  : entry.group.label || t('tasks.githubProjectList.items', 'Items')}
              </Text>
              <Text style={styles.projectGroupMeta}>{projectGroupMeta(t, entry.group)}</Text>
              <ChevronDown
                size={14}
                color={colors.textMuted}
                style={entry.collapsed ? styles.projectGroupChevronCollapsed : undefined}
              />
            </Pressable>
          )
        }
        return (
          <ProjectRow
            model={model}
            onOpen={openRow}
            row={entry.row}
            projectTitle={githubProjectTable.project.title}
          />
        )
      }}
    />
  )
}

function ProjectRow({
  model,
  onOpen,
  row,
  projectTitle
}: {
  model: ProjectBoardSheetModel
  onOpen: (row: GitHubProjectRow) => void
  row: GitHubProjectRow
  projectTitle: string
}) {
  const age = useTaskAge(row.updatedAt)
  const { colors, styles, t, findProjectRowRepo, githubProjectSummaryFields } = model
  const count = githubProjectSummaryFields.length - 4
  const repo = findProjectRowRepo(row)
  return (
    <Pressable
      style={({ pressed }) => [styles.taskRow, pressed && styles.taskRowPressed]}
      onPress={() => {
        onOpen(row)
      }}
    >
      <View style={styles.taskIcon}>
        <TaskProviderLogo provider="github" size={15} color={colors.textSecondary} />
      </View>
      <View style={styles.taskMain}>
        <View style={styles.taskTitleRow}>
          <Text style={styles.taskTitle} numberOfLines={2}>
            {row.content.title}
          </Text>
          <Text style={styles.updatedAt}>{age}</Text>
        </View>
        <View style={styles.metaRow}>
          <View
            style={[
              styles.repoDot,
              {
                backgroundColor: getRepoBadgeColor(repo ?? undefined)
              }
            ]}
          />
          <Text style={styles.subtitle} numberOfLines={1}>
            {row.itemType === 'PULL_REQUEST'
              ? t(
                  'tasks.githubProjectList.pullRequestSubtitle',
                  'Pull request · {{repository}}{{number}}',
                  {
                    repository: row.content.repository ?? projectTitle,
                    number: row.content.number ? ` #${row.content.number}` : ''
                  }
                )
              : row.itemType === 'ISSUE'
                ? t('tasks.githubProjectList.issueSubtitle', 'Issue · {{repository}}{{number}}', {
                    repository: row.content.repository ?? projectTitle,
                    number: row.content.number ? ` #${row.content.number}` : ''
                  })
                : t(
                    'tasks.githubProjectList.itemSubtitle',
                    'Project item · {{repository}}{{number}}',
                    {
                      repository: row.content.repository ?? projectTitle,
                      number: row.content.number ? ` #${row.content.number}` : ''
                    }
                  )}
          </Text>
        </View>
        {githubProjectSummaryFields.length > 0 ? (
          <View style={styles.projectFieldPillRow}>
            {githubProjectSummaryFields.slice(0, 4).map((field) => {
              const isEmpty = isProjectFieldEmpty(row, field)
              const value = isEmpty
                ? t('tasks.githubProjectList.emptyField', 'Empty')
                : projectFieldDisplayLabel(t, row, field)
              const colorValues = isEmpty ? undefined : projectFieldColorValues(row, field)
              return (
                <View key={field.id} style={styles.projectFieldPill}>
                  <Text
                    style={styles.projectFieldPillText}
                    numberOfLines={1}
                    accessibilityLabel={
                      colorValues && Platform.OS !== 'web' ? `${field.name}: ${value}` : undefined
                    }
                  >
                    {field.name}:{' '}
                    <Text style={isEmpty ? styles.projectFieldPillEmptyText : undefined}>
                      {colorValues
                        ? colorValues.map(({ name, color }, index) => (
                            <Text key={name}>
                              {index > 0 ? ', ' : ''}
                              <Text
                                aria-hidden
                                style={[
                                  styles.projectFieldPillDot,
                                  { color: githubProjectOptionHex(color) ?? colors.textMuted }
                                ]}
                              >
                                {name ? '●\u00a0' : ''}
                              </Text>
                              {name}
                            </Text>
                          ))
                        : value}
                    </Text>
                  </Text>
                </View>
              )
            })}
            {githubProjectSummaryFields.length > 4 ? (
              <View style={styles.projectFieldPill}>
                <Text style={styles.projectFieldPillText}>
                  {count === 1
                    ? t('tasks.githubProjectList.moreFields_one', '+{{count}} field', {
                        count
                      })
                    : t('tasks.githubProjectList.moreFields_other', '+{{count}} fields', {
                        count
                      })}
                </Text>
              </View>
            ) : null}
          </View>
        ) : null}
      </View>
      <View style={styles.statusPill}>
        <Text style={styles.statusText} numberOfLines={1}>
          {projectRowStatusLabel(row, t)}
        </Text>
      </View>
    </Pressable>
  )
}
