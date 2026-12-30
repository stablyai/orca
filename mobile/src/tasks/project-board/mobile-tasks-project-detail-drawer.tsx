import type { ProjectRowSheetModel } from './project-row-sheet-model'
import type { WorkspaceCreation } from '../workspace-creation/use-workspace-creation'
import { BottomDrawer } from '../../components/bottom-drawer/BottomDrawer'
import { SendToBotMenuButton } from '../../bots/send-to-bot/SendToBotMenuButton'
import { projectRowSendTarget } from '../../bots/send-to-bot/send-task-target'
import type { SendTaskToBot } from '../../bots/send-to-bot/use-send-task-to-bot'
import { View, Text } from 'react-native'
import { openExternalLink } from '../../platform/external-links/external-link'
import { ExternalLink, Copy, Plus, RefreshCw, X, GitBranch } from 'lucide-react-native'
import { TaskProviderLogo } from '../../components/icons/TaskProviderLogo'
import { LIST_LEADING_INSET, ListGroup, ListRow } from '../../components/list/ListGroup'
import {
  projectRowStatusLabel,
  canCreateWorkspaceFromProjectRow,
  projectRowType
} from '../item-detail/mobile-tasks-item-mapping'
import { projectRowMergeHead } from '../hosted-review/merge-head'
import { getMergeWaitsHint } from '../hosted-review/mobile-tasks-hosted-review'
import { renderMobileTasksProjectLoadedDetail } from './mobile-tasks-project-detail-content'

export function renderMobileTasksProjectDetailDrawer(
  model: ProjectRowSheetModel,
  creatingKey: WorkspaceCreation['creatingKey'],
  sendToBot: SendTaskToBot
) {
  const {
    colors,
    styles,
    t,
    activeProjectLabel,
    copiedLinkKey,
    copyTaskLink,
    createWorkspaceFromProjectRow,
    projectMutating,
    projectRowDetail,
    projectRowHostedRepo,
    projectRowItem,
    setMergeMethodProjectRow,
    setPendingHostedStateChange,
    projectRowHandoff,
    taskUiReady
  } = model
  const mergeHead = projectRowMergeHead(projectRowDetail)
  const projectNumber = projectRowItem?.content.number
  const createRow = projectRowItem ? (
    <ListRow
      key="create"
      title={t('tasks.projectDetailDrawer.createWorkspace', 'Create Workspace')}
      leading={<Plus size={16} color={colors.textPrimary} />}
      disabled={creatingKey === `github-project:${projectRowItem.id}`}
      onPress={() =>
        projectRowHandoff.closeThen(() => void createWorkspaceFromProjectRow(projectRowItem))
      }
    />
  ) : null
  const sendTarget =
    projectRowItem && sendToBot.offered ? projectRowSendTarget(projectRowItem) : null
  return (
    <BottomDrawer
      visible={taskUiReady && projectRowItem != null}
      {...projectRowHandoff.drawerProps}
    >
      {projectRowItem ? (
        <View>
          <View style={styles.sheetHeader}>
            <View style={styles.sheetTitleRow}>
              <TaskProviderLogo provider="github" size={16} color={colors.textPrimary} />
              <Text style={styles.sheetTitle} numberOfLines={2}>
                {projectRowItem.content.title}
              </Text>
            </View>
            <Text style={styles.sheetSubtitle}>
              {t(
                'tasks.projectDetailDrawer.projectSubtitle',
                'GitHub Project · {{repository}}{{itemNumber}}',
                {
                  repository: projectRowItem.content.repository ?? activeProjectLabel,
                  itemNumber: projectNumber ? ` #${projectNumber}` : ''
                }
              )}
            </Text>
          </View>

          <View style={styles.detailGroup}>
            <View style={styles.detailMetaGrid}>
              <View style={styles.detailMetaItem}>
                <Text style={styles.detailMetaLabel}>
                  {t('tasks.projectDetailDrawer.type', 'Type')}
                </Text>
                <Text style={styles.detailMetaValue}>
                  {projectRowItem.itemType === 'PULL_REQUEST'
                    ? t('tasks.projectDetailDrawer.pullRequest', 'Pull request')
                    : projectRowItem.itemType === 'ISSUE'
                      ? t('tasks.projectDetailDrawer.issue', 'Issue')
                      : projectRowItem.itemType === 'DRAFT_ISSUE'
                        ? t('tasks.projectDetailDrawer.draftIssue', 'Draft issue')
                        : t('tasks.projectDetailDrawer.projectItem', 'Project item')}
                </Text>
              </View>
              <View style={styles.detailMetaItem}>
                <Text style={styles.detailMetaLabel}>
                  {t('tasks.projectDetailDrawer.status', 'Status')}
                </Text>
                <Text style={styles.detailMetaValue}>
                  {projectRowStatusLabel(projectRowItem, t)}
                </Text>
              </View>
            </View>
            {renderMobileTasksProjectLoadedDetail(model)}
          </View>

          <ListGroup separatorInset={LIST_LEADING_INSET}>
            {canCreateWorkspaceFromProjectRow(projectRowItem) ? (
              sendTarget ? (
                <View key="create" style={{ flexDirection: 'row' }}>
                  <View style={{ flex: 1 }}>{createRow}</View>
                  <SendToBotMenuButton attachedTo="row" onSend={() => sendToBot.open(sendTarget)} />
                </View>
              ) : (
                createRow
              )
            ) : (
              <Text key="create-note" style={styles.groupNote}>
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
                leading={<ExternalLink size={16} color={colors.textPrimary} />}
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
                leading={<Copy size={16} color={colors.textPrimary} />}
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
                leading={
                  projectRowItem.content.state === 'CLOSED' ? (
                    <RefreshCw size={16} color={colors.textPrimary} />
                  ) : (
                    <X size={16} color={colors.textPrimary} />
                  )
                }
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
                  !projectRowHostedRepo
                    ? t(
                        'tasks.projectDetailDrawer.mergeRepositoryRequirement',
                        'Merge requires this repository in Orca.'
                      )
                    : mergeHead
                      ? undefined
                      : getMergeWaitsHint(t)
                }
                leading={<GitBranch size={16} color={colors.textPrimary} />}
                disabled={projectMutating || !projectRowHostedRepo || !mergeHead}
                onPress={() =>
                  mergeHead
                    ? setMergeMethodProjectRow({ row: projectRowItem, ...mergeHead })
                    : undefined
                }
              />
            ) : null}
          </ListGroup>
        </View>
      ) : null}
    </BottomDrawer>
  )
}
