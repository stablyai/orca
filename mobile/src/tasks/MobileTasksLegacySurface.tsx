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
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { GitBranch } from 'lucide-react-native'
import { View } from '../ui/primitives'
import { Banner } from '../ui/components/Banner'
import { ActionSheetModal } from '../components/sheets/ActionSheetModal'
import { ConfirmModal } from '../components/sheets/ConfirmModal'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import { BottomDrawerModalHost } from '../components/bottom-drawer/bottom-drawer-modal-host'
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
import { renderMobileTasksProjectDetailDrawer } from './project-board/mobile-tasks-project-detail-drawer'
import { renderMobileTasksProjectMissingRepoDrawer } from './project-board/mobile-tasks-missing-repo-drawer'
import { MobileTasksItemDetailPush } from './item-detail/mobile-tasks-item-detail-push'
import { useMobileTasksAddProject } from './project-board/use-mobile-tasks-add-project'

export function MobileTasksLegacySurface({ model }: { model: ConnectionPresentationModel }) {
  const colorScheme = useMobileColorScheme()
  const insets = useSafeAreaInsets()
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
    <View className="flex-1 bg-background" style={{ paddingTop: insets.top }}>
      <MobileTasksItemDetailPush model={model}>
        <View className="flex-1 bg-background">
          {renderMobileTasksChrome(model)}

          {error && !mobileTasksListShowsError(model) && isTasksGitHubUpdateRefusal(error) ? (
            <TasksGitHubUpdateNotice message={error} model={model} />
          ) : error && !mobileTasksListShowsError(model) ? (
            <Banner
              tone="danger"
              title={describeLoadError(error, t).message}
              className="mx-4 mb-2"
            />
          ) : null}

          {!error && provider === 'github' && githubMode === 'items'
            ? githubSourceFallbacks.map((fallback) => (
                <Banner
                  key={`github-source-fallback:${fallback.repoId}`}
                  tone="warning"
                  title={t(
                    'tasks.legacySurface.sourceFallback',
                    'Preferred issue source upstream is unavailable for {{repo}}. Using origin.',
                    { repo: fallback.repoLabel }
                  )}
                  className="mx-4 mb-2"
                />
              ))
            : null}

          {!error && provider === 'github' && githubMode === 'items'
            ? githubSourceErrors.map((sourceError) => {
                const isRetrying = retryingGithubSourceRepoPaths.has(sourceError.repoPath)
                const source = `${sourceError.source.owner}/${sourceError.source.repo}`
                return (
                  <Banner
                    key={`github-source-error:${sourceError.repoId}:${source}`}
                    tone="warning"
                    title={t(
                      'tasks.legacySurface.loadIssuesFailed',
                      "Couldn't load issues from {{source}}.",
                      { source }
                    )}
                    body={sourceError.message}
                    action={
                      loading || isRetrying
                        ? {
                            label: isRetrying
                              ? t('tasks.legacySurface.retrying', 'Retrying...')
                              : t('common.retry', 'Retry'),
                            onPress: () => {}
                          }
                        : {
                            label: t('common.retry', 'Retry'),
                            onPress: () => void retryGitHubIssueSourceFetch(sourceError.repoPath)
                          }
                    }
                    className="mx-4 mb-2"
                  />
                )
              })
            : null}

          {!error &&
          provider === 'github' &&
          githubMode === 'project' &&
          githubProjectTable?.parentFieldDropped === true ? (
            <Banner
              tone="warning"
              title={t(
                'tasks.legacySurface.subIssueDataUnavailable',
                'Sub-issue data is unavailable for your token.'
              )}
              className="mx-4 mb-2"
            />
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

        {renderMobileTasksWorkspaceCreateDrawer(model)}

        {renderMobileTasksWorkspaceCreateRepoPicker(model)}

        {renderMobileTasksWorkspaceAgentPicker(model)}

        {renderMobileTasksWorkspaceBaseBranchPicker(model)}

        {renderMobileTasksWorkspaceSparsePicker(model)}

        {renderMobileTasksWorkspaceSparseDrawer(model)}

        {renderMobileTasksSetupTrustDrawer(model)}

        {renderMobileTasksOrcaYamlTrustDrawer(model)}

        {renderMobileTasksProjectMissingRepoDrawer(model, addProject)}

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
    </View>
  )
}
