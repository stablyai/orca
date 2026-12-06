import type { ConnectionPresentationModel } from '../screen-state/use-mobile-tasks-connection-presentation'
import { BottomDrawer } from '../../components/bottom-drawer/BottomDrawer'
import { View } from '../../ui/primitives'
import { Icon } from '../../ui/icon'
import { useUiColors } from '../../ui/theme/use-ui-colors'
import { Text } from '../../ui/components/Text'
import { ListRow } from '../../ui/components/ListRow'
import { ListSection } from '../../ui/components/ListSection'
import { StatusBadge } from '../../ui/components/Badge'
import { MobileTaskListHeader } from '../task-list/mobile-task-row'
import {
  DetailChipRow,
  DetailErrorText,
  DetailLoading,
  DetailMutedText,
  DetailToggleChip
} from '../item-detail/mobile-tasks-detail-parts'
import { openExternalLink } from '../../platform/external-links/external-link'
import { ExternalLink, Copy, Plus, RefreshCw, X, GitBranch } from 'lucide-react-native'
import { TaskProviderLogo } from '../../components/icons/TaskProviderLogo'
import {
  projectRowStatusLabel,
  githubProjectOptionColor,
  canCreateWorkspaceFromProjectRow,
  projectRowType
} from '../item-detail/mobile-tasks-item-mapping'
import {
  SHOW_MOBILE_DETAIL_LABEL_CHIPS,
  SHOW_MOBILE_PROJECT_METADATA_EDITORS
} from '../task-list/mobile-tasks-options'
import { renderMobileTasksProjectFieldEditors } from './mobile-tasks-project-field-editors'
import {
  renderMobileTasksProjectLabelsEditor,
  renderMobileTasksProjectAssigneesEditor
} from './mobile-tasks-project-metadata-editors'
import { renderMobileTasksProjectLoadedDetail } from './mobile-tasks-project-detail-content'

function GitHubLogo({ size, color }: { size?: number; color?: string }) {
  return <TaskProviderLogo provider="github" size={size} color={color ?? ''} />
}

function ProjectDetailHeading({ title, subtitle }: { title: string; subtitle: string }) {
  const colors = useUiColors()
  return (
    <View className="gap-0.5 px-4 pt-2 pb-2">
      <View className="flex-row items-center gap-2">
        <Icon icon={GitHubLogo} size={20} color={colors.foreground} />
        <Text variant="headline" numberOfLines={2} accessibilityRole="header" className="flex-1">
          {title}
        </Text>
      </View>
      <Text variant="subhead" tone="muted">
        {subtitle}
      </Text>
    </View>
  )
}

export function renderMobileTasksProjectDetailDrawer(model: ConnectionPresentationModel) {
  const {
    colors,
    t,
    activeProjectLabel,
    copiedLinkKey,
    copyTaskLink,
    createWorkspaceFromProjectRow,
    creatingKey,
    mutateProjectRowIssueType,
    projectIssueTypes,
    projectIssueTypesError,
    projectIssueTypesLoading,
    projectMutating,
    projectRowDetail,
    projectRowHostedRepo,
    projectRowItem,
    setMergeMethodProjectRow,
    setPendingHostedStateChange,
    projectRowHandoff,
    taskUiReady
  } = model
  const projectNumber = projectRowItem?.content.number
  return (
    <BottomDrawer
      visible={taskUiReady && projectRowItem != null}
      {...projectRowHandoff.drawerProps}
    >
      {/* BottomDrawer still pads its content 16; Paper content carries its own 16, so it steps back out. */}
      <View className="-mx-4">
        {projectRowItem ? (
          <View>
            <ProjectDetailHeading
              title={projectRowItem.content.title}
              subtitle={t(
                'tasks.projectDetailDrawer.projectSubtitle',
                'GitHub Project · {{repository}}{{itemNumber}}',
                {
                  repository: projectRowItem.content.repository ?? activeProjectLabel,
                  itemNumber: projectNumber ? ` #${projectNumber}` : ''
                }
              )}
            />

            <ListSection variant="plain">
              <ListRow
                key="type"
                title={t('tasks.projectDetailDrawer.type', 'Type')}
                value={
                  projectRowItem.itemType === 'PULL_REQUEST'
                    ? t('tasks.projectDetailDrawer.pullRequest', 'Pull request')
                    : projectRowItem.itemType === 'ISSUE'
                      ? t('tasks.projectDetailDrawer.issue', 'Issue')
                      : projectRowItem.itemType === 'DRAFT_ISSUE'
                        ? t('tasks.projectDetailDrawer.draftIssue', 'Draft issue')
                        : t('tasks.projectDetailDrawer.projectItem', 'Project item')
                }
              />
              <ListRow
                key="status"
                title={t('tasks.projectDetailDrawer.status', 'Status')}
                value={projectRowStatusLabel(projectRowItem)}
              />
            </ListSection>

            <View className="gap-3 px-4 pt-2 pb-4">
              {SHOW_MOBILE_DETAIL_LABEL_CHIPS &&
              (projectRowDetail?.provider === 'github'
                ? projectRowDetail.labels
                : projectRowItem.content.labels.map((label) => label.name)
              ).length > 0 ? (
                <DetailChipRow>
                  {(projectRowDetail?.provider === 'github'
                    ? projectRowDetail.labels
                    : projectRowItem.content.labels.map((label) => label.name)
                  )
                    .slice(0, 6)
                    .map((label) => (
                      <StatusBadge key={label} label={label} />
                    ))}
                </DetailChipRow>
              ) : null}
              {SHOW_MOBILE_PROJECT_METADATA_EDITORS && projectRowItem.itemType === 'ISSUE' ? (
                <View className="gap-2">
                  <MobileTaskListHeader
                    first
                    title={t('tasks.projectDetailDrawer.issueType', 'Issue type')}
                    trailing={
                      projectRowItem.content.issueType?.name ??
                      t('tasks.projectDetailDrawer.noType', 'No type')
                    }
                  />
                  {projectIssueTypesLoading ? (
                    <DetailLoading
                      label={t(
                        'tasks.projectDetailDrawer.loadingIssueTypes',
                        'Loading issue types...'
                      )}
                    />
                  ) : projectIssueTypesError ? (
                    <DetailErrorText>{projectIssueTypesError}</DetailErrorText>
                  ) : projectIssueTypes.length === 0 ? (
                    <DetailMutedText>
                      {t(
                        'tasks.projectDetailDrawer.noIssueTypes',
                        'No issue types configured for this repository.'
                      )}
                    </DetailMutedText>
                  ) : (
                    <DetailChipRow>
                      {projectIssueTypes.map((issueType) => {
                        const selected = projectRowItem.content.issueType?.id === issueType.id
                        return (
                          <DetailToggleChip
                            key={issueType.id}
                            label={issueType.name}
                            selected={selected}
                            dotColor={githubProjectOptionColor(issueType.color, colors)}
                            disabled={projectMutating || selected}
                            onPress={() =>
                              void mutateProjectRowIssueType(projectRowItem, issueType)
                            }
                          />
                        )
                      })}
                      {projectRowItem.content.issueType ? (
                        <DetailToggleChip
                          label={t('tasks.projectDetailDrawer.clearType', 'Clear type')}
                          selected={false}
                          disabled={projectMutating}
                          onPress={() => void mutateProjectRowIssueType(projectRowItem, null)}
                        />
                      ) : null}
                    </DetailChipRow>
                  )}
                </View>
              ) : null}
              {renderMobileTasksProjectFieldEditors(model)}
              {renderMobileTasksProjectLabelsEditor(model)}
              {renderMobileTasksProjectAssigneesEditor(model)}
              {renderMobileTasksProjectLoadedDetail(model)}
            </View>

            <ListSection variant="plain">
              {canCreateWorkspaceFromProjectRow(projectRowItem) ? (
                <ListRow
                  key="create"
                  title={t('tasks.projectDetailDrawer.createWorkspace', 'Create Workspace')}
                  leading={{ kind: 'icon', icon: Plus }}
                  disabled={creatingKey === `github-project:${projectRowItem.id}`}
                  onPress={() =>
                    projectRowHandoff.closeThen(
                      () => void createWorkspaceFromProjectRow(projectRowItem)
                    )
                  }
                />
              ) : (
                <Text key="create-note" variant="subhead" tone="muted" className="px-4 py-3">
                  {t(
                    'tasks.projectDetailDrawer.workspaceCreationRequirement',
                    'Workspaces can only be created from GitHub issues and pull requests.'
                  )}
                </Text>
              )}
              {projectRowItem.content.url ? (
                <ListRow
                  key="open"
                  title={t('tasks.projectDetailDrawer.openInGitHub', 'Open in GitHub')}
                  leading={{ kind: 'icon', icon: ExternalLink }}
                  onPress={() => {
                    if (projectRowItem.content.url) {
                      void openExternalLink(projectRowItem.content.url)
                    }
                  }}
                />
              ) : null}
              {projectRowItem.content.url ? (
                <ListRow
                  key="copy"
                  title={
                    copiedLinkKey === `github-project:${projectRowItem.id}`
                      ? t('common.copied', 'Copied')
                      : t('tasks.projectDetailDrawer.copyGitHubLink', 'Copy GitHub link')
                  }
                  leading={{ kind: 'icon', icon: Copy }}
                  onPress={() =>
                    projectRowItem.content.url
                      ? void copyTaskLink(
                          `github-project:${projectRowItem.id}`,
                          projectRowItem.content.url
                        )
                      : undefined
                  }
                />
              ) : null}
              {projectRowType(projectRowItem) &&
              projectRowItem.content.state !== 'MERGED' &&
              projectRowItem.itemType !== 'DRAFT_ISSUE' ? (
                <ListRow
                  key="state"
                  title={
                    projectRowItem.content.state === 'CLOSED'
                      ? t('tasks.projectDetailDrawer.reopenItem', 'Reopen item')
                      : t('tasks.projectDetailDrawer.closeItem', 'Close item')
                  }
                  leading={{
                    kind: 'icon',
                    icon: projectRowItem.content.state === 'CLOSED' ? RefreshCw : X
                  }}
                  disabled={projectMutating}
                  onPress={() =>
                    setPendingHostedStateChange({
                      source: 'project',
                      row: projectRowItem,
                      nextState: projectRowItem.content.state === 'CLOSED' ? 'open' : 'closed'
                    })
                  }
                />
              ) : null}
              {projectRowItem.itemType === 'PULL_REQUEST' &&
              projectRowItem.content.state !== 'CLOSED' &&
              projectRowItem.content.state !== 'MERGED' ? (
                <ListRow
                  key="merge"
                  title={t('tasks.projectDetailDrawer.mergePullRequest', 'Merge pull request')}
                  subtitle={
                    projectRowHostedRepo
                      ? undefined
                      : t(
                          'tasks.projectDetailDrawer.mergeRepositoryRequirement',
                          'Merge requires this repository in Orca.'
                        )
                  }
                  leading={{ kind: 'icon', icon: GitBranch }}
                  disabled={projectMutating || !projectRowHostedRepo}
                  onPress={() => setMergeMethodProjectRow(projectRowItem)}
                />
              ) : null}
            </ListSection>
          </View>
        ) : null}
      </View>
    </BottomDrawer>
  )
}
