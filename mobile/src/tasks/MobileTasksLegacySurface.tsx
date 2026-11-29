import { useState } from 'react'
import {
  isTasksGitHubUpdateRefusal,
  TasksGitHubUpdateNotice
} from './item-detail/mobile-tasks-error-text'
import { describeLoadError } from '../components/feedback/load-error-description'
import {
  MobileTasksOfflineBanner,
  mobileTasksListShowsError
} from './task-list/mobile-tasks-list-state'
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
  renderMobileTasksLinearConnectDrawer,
  renderMobileTasksWorkspaceCreateTargetPicker
} from './workspace-creation/mobile-tasks-create-drawers'
import {
  renderMobileTasksWorkspaceCreateDrawer,
  renderMobileTasksWorkspaceCreateRepoPicker,
  renderMobileTasksWorkspaceAgentPicker
} from './workspace-creation/mobile-tasks-workspace-create-drawer'
import {
  renderMobileTasksWorkspaceBaseBranchPicker,
  renderMobileTasksWorkspaceSparsePicker
} from './workspace-creation/mobile-tasks-workspace-option-pickers'
import {
  renderMobileTasksWorkspaceSparseDrawer,
  renderMobileTasksSetupTrustDrawer,
  renderMobileTasksOrcaYamlTrustDrawer
} from './workspace-creation/mobile-tasks-workspace-trust-drawers'
import {
  renderMobileTasksProjectMissingRepoDrawer,
  renderMobileTasksProjectDetailDrawer
} from './project-board/mobile-tasks-project-detail-drawer'
import { MobileTasksItemDetailPush } from './item-detail/mobile-tasks-item-detail-push'
import { AddProjectDrawers } from '../project-admission/AddProjectDrawers'
import { TASK_SECONDARY_DRAWER_Z_INDEX } from './task-list/mobile-tasks-options'
import { useMobileTasksAddProject } from './project-board/use-mobile-tasks-add-project'

export function MobileTasksLegacySurface({ model }: { model: ConnectionPresentationModel }) {
  const colorScheme = useMobileColorScheme()
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const [bottomBarHeight, setBottomBarHeight] = useState(0)
  const addProject = useMobileTasksAddProject(model)
  const {
    error,
    githubMode,
    githubProjectTable,
    githubSourceErrors,
    githubSourceFallbacks,
    loading,
    mergeHostedReview,
    mergeMethodProjectRow,
    mergeMethodTaskItem,
    mergeProjectGitHubPullRequest,
    mutateProjectRowIssueOrPr,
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
    toggleGitHubStatus,
    toggleGitLabStatus
  } = model
  return (
    <SafeAreaView style={styles.container} edges={['top']}>
      <MobileTasksItemDetailPush model={model}>
        <View style={styles.container}>
          {renderMobileTasksChrome(model)}

          {error && !mobileTasksListShowsError(model) && isTasksGitHubUpdateRefusal(error) ? (
            <TasksGitHubUpdateNotice message={error} model={model} />
          ) : error && !mobileTasksListShowsError(model) ? (
            <View style={styles.errorBanner}>
              <Text style={styles.errorText}>{describeLoadError(error, t).message}</Text>
            </View>
          ) : null}

          {!error && provider === 'github' && githubMode === 'items'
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

          {!error && provider === 'github' && githubMode === 'items'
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

          <MobileTasksOfflineBanner model={model} />

          {renderMobileTasksListSurface(model, colorScheme, bottomBarHeight)}

          {renderMobileTasksSearchControl(model, setBottomBarHeight)}
        </View>
      </MobileTasksItemDetailPush>

      {/* iOS refuses stacked sibling native modals; layer Tasks sheets in one Modal by zIndex. */}
      <BottomDrawerModalHost>
        {renderMobileTasksGitHubProjectPicker(model)}

        {renderMobileTasksGitHubProjectViewPicker(model)}

        {renderMobileTasksLinearStatusPicker(model)}

        <MobileTasksFilterSheet model={model} />

        {renderMobileTasksCreateDrawer(model)}

        {renderMobileTasksCreateTargetPicker(model)}

        {renderMobileTasksLinearConnectDrawer(model)}

        {renderMobileTasksJiraConnectDrawer(model)}

        {renderMobileTasksWorkspaceCreateTargetPicker(model)}

        {renderMobileTasksWorkspaceCreateDrawer(model, colorScheme)}

        {renderMobileTasksWorkspaceCreateRepoPicker(model)}

        {renderMobileTasksWorkspaceAgentPicker(model)}

        {renderMobileTasksWorkspaceBaseBranchPicker(model)}

        {renderMobileTasksWorkspaceSparsePicker(model)}

        {renderMobileTasksWorkspaceSparseDrawer(model)}

        {renderMobileTasksSetupTrustDrawer(model)}

        {renderMobileTasksOrcaYamlTrustDrawer(model)}

        {renderMobileTasksProjectMissingRepoDrawer(model, addProject)}

        <AddProjectDrawers
          flow={addProject.flow}
          visible={addProject.visible}
          // Above the project item, which stays open under the Not in Orca sheet.
          zIndex={TASK_SECONDARY_DRAWER_Z_INDEX}
        />

        {renderMobileTasksProjectDetailDrawer(model)}

        <ActionSheetModal
          visible={taskUiReady && mergeMethodProjectRow != null}
          title={t('tasks.legacySurface.mergeMethodTitle', 'Merge method')}
          message={t(
            'tasks.legacySurface.pullRequestMergeMessage',
            'Choose how this pull request should be merged.'
          )}
          actions={
            mergeMethodProjectRow
              ? (['squash', 'merge', 'rebase'] as const).map((method) => ({
                  label: getHostedReviewMergeMethodLabel(t, method),
                  icon: GitBranch,
                  onPress: () => {
                    setPendingProjectGitHubMerge({ row: mergeMethodProjectRow, method })
                  }
                }))
              : []
          }
          onClose={() => setMergeMethodProjectRow(null)}
        />
        <ActionSheetModal
          visible={taskUiReady && mergeMethodTaskItem != null}
          title={t('tasks.legacySurface.mergeMethodTitle', 'Merge method')}
          message={
            mergeMethodTaskItem?.provider === 'gitlab'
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
              ? (mergeMethodTaskItem.provider === 'gitlab'
                  ? (['merge', 'squash', 'rebase'] as const)
                  : (['squash', 'merge', 'rebase'] as const)
                ).map((method) => ({
                  label:
                    mergeMethodTaskItem.provider === 'gitlab' && method === 'merge'
                      ? t('tasks.legacySurface.mergeAction', 'Merge')
                      : getHostedReviewMergeMethodLabel(t, method),
                  icon: GitBranch,
                  onPress: () => {
                    const item = mergeMethodTaskItem
                    setPendingHostedMerge({ item, method })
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
            void mergeHostedReview(pendingHostedMerge.item, pendingHostedMerge.method)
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
              pendingProjectGitHubMerge.method
            )
          }}
          onCancel={() => setPendingProjectGitHubMerge(null)}
        />
        <ConfirmModal
          visible={taskUiReady && pendingHostedStateChange != null}
          title={
            pendingHostedStateChange
              ? getHostedStateConfirmTitle(pendingHostedStateChange)
              : t('tasks.legacySurface.updateItemTitle', 'Update Item')
          }
          message={
            pendingHostedStateChange
              ? getHostedStateConfirmMessage(pendingHostedStateChange)
              : undefined
          }
          confirmLabel={
            pendingHostedStateChange
              ? getHostedStateConfirmLabel(pendingHostedStateChange)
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
    </SafeAreaView>
  )
}
