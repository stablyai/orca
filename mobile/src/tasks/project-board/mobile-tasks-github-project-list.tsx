import { projectContentField } from '../../../../src/shared/github/projects/project-content-field'
import type { ConnectionPresentationModel } from '../screen-state/use-mobile-tasks-connection-presentation'
import type { ReactNode } from 'react'
import { FlatList, StyleSheet } from 'react-native'
import type { MobileColorScheme } from '../../theme/mobile-theme'
import { Inbox } from 'lucide-react-native'
import { TaskProviderLogo } from '../../components/icons/TaskProviderLogo'
import { MotionSurface, Pressable, View } from '../../ui/primitives'
import { Icon } from '../../ui/icon'
import { ChevronDownGlyph } from '../../ui/glyphs'
import { pressFillStyle } from '../../ui/press'
import { useUiColors } from '../../ui/theme/use-ui-colors'
import { Text } from '../../ui/components/Text'
import { StatusBadge } from '../../ui/components/Badge'
import { EmptyState } from '../../ui/components/EmptyState'
import { Spinner } from '../../ui/components/Progress'
import { MobileLoadErrorState, MobileNoMatchState } from '../../components/feedback/MobileStateView'
import { clearMobileTasksSearch } from '../screen/mobile-tasks-search-control'
import { projectGroupMeta, projectFieldDisplayLabel } from './mobile-tasks-project-fields'
import { formatUpdatedAt, projectRowStatusLabel } from '../item-detail/mobile-tasks-item-mapping'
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

function GitHubLogo({ size, color }: { size?: number; color?: string }) {
  return <TaskProviderLogo provider="github" size={size} color={color ?? ''} />
}

function ProjectStateBody({ bottomInset, children }: { bottomInset: number; children: ReactNode }) {
  return (
    <View className="flex-1 items-center justify-center" style={{ paddingBottom: bottomInset }}>
      {children}
    </View>
  )
}

// A plain list's section header that folds its group: footnote muted, the count and a 16 chevron.
function ProjectGroupHeader({
  title,
  meta,
  collapsed,
  onPress
}: {
  title: string
  meta: string
  collapsed: boolean
  onPress: () => void
}) {
  const colors = useUiColors()
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ expanded: !collapsed }}
      onPress={onPress}
    >
      {({ pressed }) => (
        <MotionSurface
          className="flex-row items-center gap-2 px-4 pt-6 pb-2"
          style={pressFillStyle(pressed, colors.fillPressed)}
        >
          <Text variant="footnote" tone="muted" numberOfLines={1} className="min-w-0 flex-1">
            {title}
          </Text>
          <Text variant="footnote" tone="muted">
            {meta}
          </Text>
          <View style={collapsed ? { transform: [{ rotate: '-90deg' }] } : undefined}>
            <Icon icon={ChevronDownGlyph} size={16} color={colors.mutedForeground} />
          </View>
        </MotionSurface>
      )}
    </Pressable>
  )
}

// Paper's two-line list row with the project's field values under it as soft badges.
function ProjectRow({
  title,
  subtitle,
  repoColor,
  time,
  status,
  fields,
  separator,
  onPress
}: {
  title: string
  subtitle: string
  repoColor: string
  time: string
  status: string
  fields: ReactNode
  separator: boolean
  onPress: () => void
}) {
  const colors = useUiColors()
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={title} onPress={onPress}>
      {({ pressed }) => (
        <MotionSurface
          className="flex-row items-start gap-3 px-4 py-3"
          style={pressFillStyle(pressed, colors.fillPressed)}
        >
          <View className="size-10 items-center justify-center rounded-md bg-fill">
            <Icon icon={GitHubLogo} size={20} color={colors.mutedForeground} />
          </View>
          <View className="min-w-0 flex-1">
            <Text variant="headline" numberOfLines={2}>
              {title}
            </Text>
            <View className="flex-row items-center gap-1.5">
              {/* The repo's own badge colour. */}
              <View className="size-2 rounded-full" style={{ backgroundColor: repoColor }} />
              <Text variant="subhead" tone="muted" numberOfLines={1} className="shrink">
                {subtitle}
              </Text>
            </View>
            {fields}
          </View>
          <View className="max-w-28 items-end gap-0.5 pt-0.5">
            <Text variant="footnote" tone="muted" numberOfLines={1}>
              {time}
            </Text>
            <StatusBadge label={status} />
          </View>
          {separator ? (
            <View
              pointerEvents="none"
              className="absolute right-0 bottom-0 left-[68px] bg-separator"
              style={{ height: StyleSheet.hairlineWidth }}
            />
          ) : null}
        </MotionSurface>
      )}
    </Pressable>
  )
}

export function renderMobileTasksGitHubProjectList(
  model: ConnectionPresentationModel,
  colorScheme: MobileColorScheme,
  bottomBarHeight: number
) {
  const {
    t,
    activeGitHubProject,
    findProjectRowRepo,
    githubProjectError,
    githubProjectListEntries,
    githubProjectLoading,
    githubProjectRepoSlugReady,
    githubProjectSummaryFields,
    githubProjectTable,
    hasSearch,
    insets,
    refreshGitHubProject,
    setCollapsedGitHubProjectGroups,
    setProjectRowItem,
    setShowGitHubProjectPicker,
    taskUiReady,
    visibleGitHubProjectRows
  } = model
  const count = githubProjectSummaryFields.length - 4
  return githubProjectLoading ? (
    <ProjectStateBody bottomInset={bottomBarHeight}>
      <Spinner label={t('tasks.githubProjectList.loading', 'Loading project…')} />
    </ProjectStateBody>
  ) : !activeGitHubProject ? (
    <View className="flex-1" style={{ paddingBottom: bottomBarHeight }}>
      <EmptyState
        icon={GitHubLogo}
        title={t('tasks.githubProjectList.chooseProject', 'Choose a GitHub project')}
        action={
          taskUiReady
            ? {
                label: t('tasks.githubProjectList.browseProjects', 'Browse projects'),
                onPress: () => setShowGitHubProjectPicker(true)
              }
            : undefined
        }
      />
    </View>
  ) : githubProjectError ? (
    <MobileLoadErrorState
      error={githubProjectError}
      onRetry={() => void refreshGitHubProject()}
      bottomInset={bottomBarHeight}
    />
  ) : githubProjectTable && !githubProjectRepoSlugReady ? (
    <ProjectStateBody bottomInset={bottomBarHeight}>
      <Spinner label={t('tasks.githubProjectList.loading', 'Loading project…')} />
    </ProjectStateBody>
  ) : (!githubProjectTable || visibleGitHubProjectRows.length === 0) && hasSearch ? (
    <MobileNoMatchState
      message={t('tasks.githubProjectList.noMatches', 'No project items match.')}
      onClear={() => clearMobileTasksSearch(model)}
      bottomInset={bottomBarHeight}
    />
  ) : !githubProjectTable || visibleGitHubProjectRows.length === 0 ? (
    <View className="flex-1" style={{ paddingBottom: bottomBarHeight }}>
      <EmptyState icon={Inbox} title={t('tasks.githubProjectList.noItems', 'No project items')} />
    </View>
  ) : (
    <FlatList
      data={githubProjectListEntries}
      extraData={colorScheme}
      keyExtractor={(entry) => (entry.type === 'group' ? `group:${entry.group.key}` : entry.row.id)}
      contentContainerStyle={{ paddingBottom: 16 + Math.max(insets.bottom, bottomBarHeight) }}
      refreshing={githubProjectLoading}
      onRefresh={refreshGitHubProject}
      renderItem={({ item: entry, index }) => {
        if (entry.type === 'group') {
          return (
            <ProjectGroupHeader
              title={entry.group.label || t('tasks.githubProjectList.items', 'Items')}
              meta={projectGroupMeta(entry.group)}
              collapsed={entry.collapsed}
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
            />
          )
        }
        const row = entry.row
        const repo = findProjectRowRepo(row)
        const next = githubProjectListEntries[index + 1]
        const subtitleArgs = {
          repository: row.content.repository ?? githubProjectTable.project.title,
          number: row.content.number ? ` #${row.content.number}` : ''
        }
        return (
          <ProjectRow
            title={row.content.title}
            subtitle={
              row.itemType === 'PULL_REQUEST'
                ? t(
                    'tasks.githubProjectList.pullRequestSubtitle',
                    'Pull request · {{repository}}{{number}}',
                    subtitleArgs
                  )
                : row.itemType === 'ISSUE'
                  ? t(
                      'tasks.githubProjectList.issueSubtitle',
                      'Issue · {{repository}}{{number}}',
                      subtitleArgs
                    )
                  : t(
                      'tasks.githubProjectList.itemSubtitle',
                      'Project item · {{repository}}{{number}}',
                      subtitleArgs
                    )
            }
            repoColor={getRepoBadgeColor(repo ?? undefined)}
            time={formatUpdatedAt(row.updatedAt)}
            status={projectRowStatusLabel(row)}
            separator={next !== undefined && next.type !== 'group'}
            onPress={() => setProjectRowItem(row)}
            fields={
              githubProjectSummaryFields.length > 0 ? (
                <View className="mt-1 flex-row flex-wrap gap-1">
                  {githubProjectSummaryFields.slice(0, 4).map((field) => {
                    const isEmpty = isProjectFieldEmpty(row, field)
                    const value = isEmpty
                      ? t('tasks.githubProjectList.emptyField', 'Empty')
                      : projectFieldDisplayLabel(t, row, field)
                    return <StatusBadge key={field.id} label={`${field.name}: ${value}`} />
                  })}
                  {githubProjectSummaryFields.length > 4 ? (
                    <StatusBadge
                      label={
                        count === 1
                          ? t('tasks.githubProjectList.moreFields_one', '+{{count}} field', {
                              count
                            })
                          : t('tasks.githubProjectList.moreFields_other', '+{{count}} fields', {
                              count
                            })
                      }
                    />
                  ) : null}
                </View>
              ) : null
            }
          />
        )
      }}
    />
  )
}
