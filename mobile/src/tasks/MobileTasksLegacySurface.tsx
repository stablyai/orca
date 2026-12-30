import { useMemo, useState } from 'react'
import {
  isTasksGitHubUpdateRefusal,
  TasksGitHubUpdateNotice
} from './item-detail/tasks-github-update-notice'
import { TaskItemFailures } from './item-detail/mobile-tasks-item-failures'
import { RouteOfflineBanner } from '../components/host-connection/RouteOfflineBanner'
import { TaskErrorBanner } from './screen/task-error-banner'
import { mobileTasksListShowsError } from './task-list/mobile-tasks-list-state'
import type { ConnectionPresentationModel } from './screen-state/use-mobile-tasks-connection-presentation'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { SafeAreaView } from 'react-native-safe-area-context'
import { View, Text, Pressable } from 'react-native'
import { AlertTriangle, GitBranch } from 'lucide-react-native'
import { pressedStyle } from '../theme/mobile-theme'
import { ActionSheetModal } from '../components/sheets/ActionSheetModal'
import { ConfirmModal } from '../components/sheets/ConfirmModal'
import { useThemedStyles } from '../theme/themed-styles'
import { useMobileColorScheme, useMobileColors } from '../theme/use-mobile-color-scheme'
import { BottomDrawerModalHost } from '../components/bottom-drawer/bottom-drawer-modal-host'
import { stylesSheet } from './mobile-tasks-legacy-styles'
import {
  getHostedReviewMergeMethodLabel,
  getHostedMergeConfirmMessage,
  getProjectGitHubMergeConfirmMessage,
  getHostedStateConfirmTitle,
  getHostedStateConfirmMessage,
  getHostedStateConfirmLabel
} from './hosted-review/mobile-tasks-hosted-review'
import { renderMobileTasksChrome } from './screen/mobile-tasks-screen-chrome'
import { newTaskTabLists } from './task-list/use-task-list-place'
import { renderMobileTasksListSurface } from './task-list/mobile-tasks-list-surface'
import { renderMobileTasksJiraConnectDrawer } from './providers/jira/MobileTasksJiraConnectDrawer'
import { renderMobileTasksSearchControl } from './screen/mobile-tasks-search-control'
import { MobileTasksFilterSheet } from './screen/mobile-tasks-filter-sheet'
import {
  renderMobileTasksGitHubProjectPicker,
  renderMobileTasksGitHubProjectViewPicker
} from './project-board/mobile-tasks-github-project-pickers'
import { renderMobileTasksLinearStatusPicker } from './providers/linear/mobile-tasks-linear-status-picker'
import {
  renderMobileTasksCreateDrawer,
  renderMobileTasksCreateTargetPicker,
  renderMobileTasksLinearConnectDrawer
} from './workspace-creation/mobile-tasks-create-drawers'
import type { WorkspaceCreation } from './workspace-creation/use-workspace-creation'
import { WorkspaceCreationSheets } from './workspace-creation/workspace-creation-sheets'
import type { ProjectBoard } from './project-board/use-project-board'
import type { ProjectRowOwner } from './project-board/project-row-sheet-model'
import { renderMobileTasksProjectDetailDrawer } from './project-board/mobile-tasks-project-detail-drawer'
import { renderMobileTasksProjectMissingRepoDrawer } from './project-board/mobile-tasks-missing-repo-drawer'
import { MobileTasksItemDetailPush } from './item-detail/mobile-tasks-item-detail-push'
import { resolveGitHubPRMergeMethods } from '../../../src/shared/github/pull-requests/merge/pull-request-merge-methods'
import { useSendTaskToBot } from '../bots/send-to-bot/use-send-task-to-bot'
import { useMobileTasksAddProject } from './project-board/use-mobile-tasks-add-project'

export function MobileTasksLegacySurface({
  screen,
  projectBoard,
  projectRow,
  workspaceCreation
}: {
  screen: ConnectionPresentationModel
  projectBoard: ProjectBoard
  projectRow: ProjectRowOwner
  workspaceCreation: WorkspaceCreation
}) {
  // Kept while only this surface renders again, so the bars and list are not drawn anew.
  const boardScreen = useMemo(() => ({ ...screen, ...projectBoard }), [screen, projectBoard])
  const projectRowSheet = { ...boardScreen, ...projectRow }
  const colorScheme = useMobileColorScheme()
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const [bottomBarHeight, setBottomBarHeight] = useState(0)
  const [tabLists] = useState(newTaskTabLists)
  const addProject = useMobileTasksAddProject(projectRowSheet, workspaceCreation.form.target)
  const sendToBot = useSendTaskToBot(screen, projectRow)
  const {
    error,
    githubMode,
    githubSourceErrors,
    githubSourceFallbacks,
    listsGitHub,
    loading,
    mergeHostedReview,
    mergeMethodProjectRow,
    mergeMethodTaskItem,
    pendingHostedMerge,
    pendingHostedStateChange,
    pendingProjectGitHubMerge,
    provider,
    retryGitHubIssueSourceFetch,
    retryingGithubSourceRepoPaths,
    setMergeMethodProjectRow,
    setMergeMethodTaskItem,
    setPendingHostedMerge,
    setPendingHostedStateChange,
    setPendingProjectGitHubMerge,
    taskUiReady,
    tasksView,
    toggleGitHubStatus,
    toggleGitLabStatus
  } = screen
  const { githubProjectTable } = projectBoard
  const { mergeProjectGitHubPullRequest, mutateProjectRowIssueOrPr, setProjectRowItem } = projectRow
  return (
    <View style={styles.container}>
      <MobileTasksItemDetailPush
        model={screen}
        workspaceCreation={workspaceCreation}
        sendToBot={sendToBot}
      >
        <SafeAreaView style={styles.container} edges={['top']}>
          {renderMobileTasksChrome(boardScreen, tabLists)}

          {error && !mobileTasksListShowsError(screen) && isTasksGitHubUpdateRefusal(error) ? (
            <TasksGitHubUpdateNotice message={error} model={screen} />
          ) : error && !mobileTasksListShowsError(screen) ? (
            <TaskErrorBanner
              error={error}
              onRetry={taskUiReady ? () => void screen.refreshTasks() : undefined}
            />
          ) : null}

          <TaskItemFailures model={screen} />

          {!error && tasksView !== 'board' && listsGitHub
            ? githubSourceFallbacks.map((fallback) => (
                <View
                  key={`github-source-fallback:${fallback.repoId}`}
                  style={styles.sourceNoticeBanner}
                >
                  <Text style={styles.sourceNoticeText}>
                    {t(
                      'tasks.legacySurface.sourceFallback',
                      'Preferred issue source upstream is unavailable for {{repo}}. Using origin.',
                      { repo: fallback.repoLabel }
                    )}
                  </Text>
                </View>
              ))
            : null}

          {!error && tasksView !== 'board' && listsGitHub
            ? githubSourceErrors.map((sourceError) => {
                const isRetrying = retryingGithubSourceRepoPaths.has(sourceError.repoPath)
                const sourceErrorParts = t(
                  'tasks.legacySurface.loadIssuesFailed',
                  "Couldn't load issues from {{source}}.",
                  { source: '\uFFFC' }
                ).split('\uFFFC')
                return (
                  <View
                    key={`github-source-error:${sourceError.repoId}:${sourceError.source.owner}/${sourceError.source.repo}`}
                    style={styles.sourceErrorBanner}
                  >
                    <View style={styles.sourceErrorCopy}>
                      <Text style={styles.sourceErrorText}>
                        {sourceErrorParts[0]}
                        <Text style={styles.sourceErrorSlug}>
                          {sourceError.source.owner}/{sourceError.source.repo}
                        </Text>
                        {sourceErrorParts.slice(1).join('')}
                      </Text>
                      <Text style={styles.sourceErrorMessage} numberOfLines={2}>
                        {sourceError.message}
                      </Text>
                    </View>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={t(
                        'tasks.legacySurface.retryLoadingIssues',
                        'Retry loading issues from {{source}}',
                        { source: `${sourceError.source.owner}/${sourceError.source.repo}` }
                      )}
                      style={({ pressed }) => [styles.sourceErrorRetry, pressed && pressedStyle]}
                      disabled={loading || isRetrying}
                      onPress={() => void retryGitHubIssueSourceFetch(sourceError.repoPath)}
                    >
                      <Text style={styles.sourceErrorRetryText}>
                        {isRetrying
                          ? t('tasks.legacySurface.retrying', 'Retrying...')
                          : t('common.retry', 'Retry')}
                      </Text>
                    </Pressable>
                  </View>
                )
              })
            : null}

          {!error &&
          provider === 'github' &&
          githubMode === 'project' &&
          githubProjectTable?.parentFieldDropped === true ? (
            <View style={styles.projectDataNotice}>
              <AlertTriangle size={15} color={colors.statusAmber} />
              <Text style={styles.projectDataNoticeText}>
                {t(
                  'tasks.legacySurface.subIssueDataUnavailable',
                  'Sub-issue data is unavailable for your token.'
                )}
              </Text>
            </View>
          ) : null}

          <RouteOfflineBanner hasData={screen.showsKeptRows} asOf={screen.rowsReadAt} live />

          {renderMobileTasksListSurface(
            boardScreen,
            setProjectRowItem,
            colorScheme,
            bottomBarHeight,
            tabLists
          )}

          {renderMobileTasksSearchControl(boardScreen, setBottomBarHeight)}
        </SafeAreaView>
      </MobileTasksItemDetailPush>

      {/* iOS refuses stacked sibling native modals; layer Tasks sheets in one Modal by zIndex. */}
      <BottomDrawerModalHost>
        {renderMobileTasksGitHubProjectPicker(boardScreen)}

        {renderMobileTasksGitHubProjectViewPicker(boardScreen)}

        {renderMobileTasksLinearStatusPicker(screen)}

        <MobileTasksFilterSheet model={boardScreen} />

        {renderMobileTasksCreateDrawer(screen)}

        {renderMobileTasksCreateTargetPicker(screen)}

        {renderMobileTasksLinearConnectDrawer(screen)}

        {renderMobileTasksJiraConnectDrawer(screen)}

        <WorkspaceCreationSheets
          screen={screen}
          workspaceCreation={workspaceCreation}
          colorScheme={colorScheme}
        />

        {renderMobileTasksProjectMissingRepoDrawer(screen, projectRow, addProject)}

        {renderMobileTasksProjectDetailDrawer(
          projectRowSheet,
          workspaceCreation.creatingKey,
          sendToBot
        )}

        {sendToBot.drawer}

        <ActionSheetModal
          visible={taskUiReady && mergeMethodProjectRow != null}
          title={t('tasks.legacySurface.mergeMethodTitle', 'Merge method')}
          message={t(
            'tasks.legacySurface.pullRequestMergeMessage',
            'Choose how this pull request should be merged.'
          )}
          actions={
            mergeMethodProjectRow
              ? resolveGitHubPRMergeMethods(mergeMethodProjectRow.mergeMethodSettings).methods.map(
                  (method) => ({
                    label: getHostedReviewMergeMethodLabel(t, method),
                    icon: GitBranch,
                    onPress: () => {
                      setPendingProjectGitHubMerge({ ...mergeMethodProjectRow, method })
                    }
                  })
                )
              : []
          }
          onClose={() => setMergeMethodProjectRow(null)}
        />
        <ActionSheetModal
          visible={taskUiReady && mergeMethodTaskItem != null}
          title={t('tasks.legacySurface.mergeMethodTitle', 'Merge method')}
          message={
            mergeMethodTaskItem?.item.provider === 'gitlab'
              ? t(
                  'tasks.legacySurface.mergeRequestMergeMessage',
                  'Choose how this merge request should be merged.'
                )
              : t(
                  'tasks.legacySurface.pullRequestMergeMessage',
                  'Choose how this pull request should be merged.'
                )
          }
          actions={
            mergeMethodTaskItem
              ? (mergeMethodTaskItem.item.provider === 'gitlab'
                  ? (['merge', 'squash', 'rebase'] as const)
                  : resolveGitHubPRMergeMethods(mergeMethodTaskItem.item.source.mergeMethodSettings)
                      .methods
                ).map((method) => ({
                  label:
                    mergeMethodTaskItem.item.provider === 'gitlab' && method === 'merge'
                      ? t('tasks.legacySurface.mergeAction', 'Merge')
                      : getHostedReviewMergeMethodLabel(t, method),
                  icon: GitBranch,
                  onPress: () => {
                    setPendingHostedMerge({ ...mergeMethodTaskItem, method })
                  }
                }))
              : []
          }
          onClose={() => setMergeMethodTaskItem(null)}
        />
        <ConfirmModal
          visible={taskUiReady && pendingHostedMerge != null}
          title={
            pendingHostedMerge?.item.provider === 'gitlab'
              ? t('tasks.legacySurface.mergeRequestTitle', 'Merge Request')
              : t('tasks.legacySurface.mergePullRequestTitle', 'Merge Pull Request')
          }
          message={
            pendingHostedMerge ? getHostedMergeConfirmMessage(t, pendingHostedMerge) : undefined
          }
          confirmLabel={
            pendingHostedMerge
              ? getHostedReviewMergeMethodLabel(t, pendingHostedMerge.method)
              : t('tasks.legacySurface.mergeAction', 'Merge')
          }
          onConfirm={() => {
            if (!taskUiReady || !pendingHostedMerge) {
              return
            }
            void mergeHostedReview(
              pendingHostedMerge.item,
              pendingHostedMerge.method,
              pendingHostedMerge.headSha
            )
          }}
          onCancel={() => setPendingHostedMerge(null)}
        />
        <ConfirmModal
          visible={taskUiReady && pendingProjectGitHubMerge != null}
          title={t('tasks.legacySurface.mergePullRequestTitle', 'Merge Pull Request')}
          message={
            pendingProjectGitHubMerge
              ? getProjectGitHubMergeConfirmMessage(t, pendingProjectGitHubMerge)
              : undefined
          }
          confirmLabel={
            pendingProjectGitHubMerge
              ? getHostedReviewMergeMethodLabel(t, pendingProjectGitHubMerge.method)
              : t('tasks.legacySurface.mergeAction', 'Merge')
          }
          onConfirm={() => {
            if (!taskUiReady || !pendingProjectGitHubMerge) {
              return
            }
            void mergeProjectGitHubPullRequest(
              pendingProjectGitHubMerge.row,
              pendingProjectGitHubMerge.method,
              pendingProjectGitHubMerge.headSha
            )
          }}
          onCancel={() => setPendingProjectGitHubMerge(null)}
        />
        <ConfirmModal
          visible={taskUiReady && pendingHostedStateChange != null}
          title={
            pendingHostedStateChange
              ? getHostedStateConfirmTitle(pendingHostedStateChange, t)
              : t('tasks.legacySurface.updateItemTitle', 'Update Item')
          }
          message={
            pendingHostedStateChange
              ? getHostedStateConfirmMessage(pendingHostedStateChange, t)
              : undefined
          }
          confirmLabel={
            pendingHostedStateChange
              ? getHostedStateConfirmLabel(pendingHostedStateChange, t)
              : t('common.confirm', 'Confirm')
          }
          destructive={pendingHostedStateChange?.nextState === 'closed'}
          onConfirm={() => {
            if (!taskUiReady || !pendingHostedStateChange) {
              return
            }
            if (pendingHostedStateChange.source === 'task') {
              if (pendingHostedStateChange.item.provider === 'gitlab') {
                void toggleGitLabStatus(pendingHostedStateChange.item)
                return
              }
              void toggleGitHubStatus(pendingHostedStateChange.item)
              return
            }
            void mutateProjectRowIssueOrPr(pendingHostedStateChange.row, {
              state: pendingHostedStateChange.nextState
            })
          }}
          onCancel={() => setPendingHostedStateChange(null)}
        />
      </BottomDrawerModalHost>
    </View>
  )
}
