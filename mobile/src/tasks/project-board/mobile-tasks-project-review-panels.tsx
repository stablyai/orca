import type { ConnectionPresentationModel } from '../screen-state/use-mobile-tasks-connection-presentation'
import { isBrokenCheck } from '../../../../src/shared/source-control/checks/pr-checks-fix-prompt'
import { SHOW_MOBILE_PROJECT_REVIEW_PANELS } from '../task-list/mobile-tasks-options'
import {
  getGitHubReviewSummary,
  getGitHubReviewerRows
} from '../hosted-review/mobile-tasks-hosted-review'
import { splitReviewerList } from '../item-detail/mobile-tasks-reviewer-linear'
import { projectRowType } from '../item-detail/mobile-tasks-item-mapping'
import { GitHubPrFileDiff } from '../hosted-review/MobileTasksPrFileDiff'
import { ExternalLink } from 'lucide-react-native'
import { MotionSurface, Pressable, View } from '../../ui/primitives'
import { Icon } from '../../ui/icon'
import { pressFillStyle } from '../../ui/press'
import { Text } from '../../ui/components/Text'
import { TextField } from '../../ui/components/TextField'
import { Button } from '../../ui/components/Button'
import { Avatar } from '../../ui/components/Avatar'
import { Spinner } from '../../ui/components/Progress'
import { MobileTaskListHeader } from '../task-list/mobile-task-row'
import {
  DetailChipRow,
  DetailErrorText,
  DetailLoading,
  DetailMutedText,
  DetailToggleChip
} from '../item-detail/mobile-tasks-detail-parts'
import { openExternalLink } from '../../platform/external-links/external-link'

export function renderMobileTasksProjectReviewPanels(model: ConnectionPresentationModel) {
  const {
    uiColors,
    t,
    addProjectGitHubFileReviewComment,
    expandedPrFilePath,
    prFileCommentDrafts,
    prFileContents,
    prFileLoadingPath,
    projectAssignableUsersError,
    projectAssignableUsersLoading,
    projectMutating,
    projectReviewerCandidates,
    projectReviewersDraft,
    projectRowDetail,
    projectRowHostedRepo,
    projectRowItem,
    projectSelectedReviewerLogins,
    refreshProjectGitHubChecks,
    requestProjectGitHubReviewers,
    rerunProjectGitHubChecks,
    setPrFileCommentDrafts,
    setProjectReviewersDraft,
    toggleProjectGitHubFileExpansion,
    toggleProjectGitHubFileViewed
  } = model
  if (!projectRowItem) {
    return null
  }
  return SHOW_MOBILE_PROJECT_REVIEW_PANELS &&
    projectRowItem.itemType === 'PULL_REQUEST' &&
    projectRowDetail?.provider === 'github' &&
    projectRowHostedRepo ? (
    <>
      <View className="gap-2">
        <View className="-mx-4">
          <MobileTaskListHeader
            first={false}
            title={t('tasks.projectReviewPanels.reviewers', 'Reviewers')}
            trailing={getGitHubReviewSummary(projectRowDetail)}
          />
        </View>
        {getGitHubReviewerRows(projectRowDetail).length === 0 ? (
          <DetailMutedText>
            {t('tasks.projectReviewPanels.noReviewers', 'No reviewers requested.')}
          </DetailMutedText>
        ) : (
          getGitHubReviewerRows(projectRowDetail).map((reviewer) => (
            <View key={reviewer.login} className="flex-row items-center gap-3 py-1">
              <Avatar size={24} name={reviewer.login} />
              <View className="min-w-0 flex-1">
                <Text numberOfLines={1}>{reviewer.login}</Text>
                {reviewer.name ? (
                  <Text variant="subhead" tone="muted" numberOfLines={1}>
                    {reviewer.name}
                  </Text>
                ) : null}
              </View>
              <Text variant="footnote" tone="muted">
                {reviewer.stateLabel}
              </Text>
            </View>
          ))
        )}
        {projectAssignableUsersLoading ? (
          <DetailLoading
            label={t('tasks.projectReviewPanels.loadingReviewers', 'Loading reviewers...')}
          />
        ) : projectAssignableUsersError ? (
          <DetailErrorText>{projectAssignableUsersError}</DetailErrorText>
        ) : projectReviewerCandidates.length === 0 ? (
          <DetailMutedText>
            {t('tasks.projectReviewPanels.noSuggestions', 'No reviewer suggestions found.')}
          </DetailMutedText>
        ) : (
          <DetailChipRow>
            {projectReviewerCandidates.map((user) => {
              const selected = projectSelectedReviewerLogins.has(user.login.trim().toLowerCase())
              return (
                <DetailToggleChip
                  key={user.login}
                  label={user.login}
                  selected={selected}
                  disabled={projectMutating || selected}
                  onPress={() => void requestProjectGitHubReviewers(projectRowItem, [user.login])}
                />
              )
            })}
          </DetailChipRow>
        )}
        <TextField
          value={projectReviewersDraft}
          onChangeText={setProjectReviewersDraft}
          label={t('tasks.projectReviewPanels.requestReviewers', 'Request reviewers')}
          autoCapitalize="none"
        />
        <View className="items-start">
          <Button
            size="sm"
            variant="secondary"
            label={t('tasks.projectReviewPanels.requestReview', 'Request review')}
            disabled={projectMutating || splitReviewerList(projectReviewersDraft).length === 0}
            onPress={() => void requestProjectGitHubReviewers(projectRowItem)}
          />
        </View>
      </View>

      {projectRowType(projectRowItem) === 'pr' ? (
        <View className="gap-2">
          <View className="-mx-4">
            <MobileTaskListHeader
              first={false}
              title={t('tasks.projectReviewPanels.checks', 'Checks')}
            />
          </View>
          <View className="flex-row flex-wrap items-center gap-1">
            <View className="items-start">
              <Button
                size="sm"
                variant="secondary"
                label={t('common.refresh', 'Refresh')}
                disabled={projectMutating}
                onPress={() => void refreshProjectGitHubChecks(projectRowItem)}
              />
            </View>
            <View className="items-start">
              <Button
                size="sm"
                variant="secondary"
                label={t('tasks.rerunUnsuccessful', 'Retry checks')}
                disabled={projectMutating || !projectRowDetail.checks.some(isBrokenCheck)}
                onPress={() => void rerunProjectGitHubChecks(projectRowItem, true)}
              />
            </View>
            <View className="items-start">
              <Button
                size="sm"
                variant="secondary"
                label={t('tasks.projectReviewPanels.rerunAll', 'Rerun all')}
                disabled={projectMutating || projectRowDetail.checks.length === 0}
                onPress={() => void rerunProjectGitHubChecks(projectRowItem, false)}
              />
            </View>
          </View>
          {projectRowDetail.checks.length === 0 ? (
            <DetailMutedText>
              {t('tasks.projectReviewPanels.noChecks', 'No checks found.')}
            </DetailMutedText>
          ) : (
            projectRowDetail.checks.map((check) => (
              <Pressable
                key={`${check.name}:${check.status}:${check.url ?? ''}`}
                disabled={!check.url}
                onPress={() => {
                  if (check.url) {
                    void openExternalLink(check.url)
                  }
                }}
              >
                {({ pressed }) => (
                  <MotionSurface
                    className="flex-row items-center justify-between gap-2 rounded-sm py-0.5"
                    style={pressFillStyle(pressed, uiColors.fillPressed)}
                  >
                    <Text variant="subhead" tone="muted" numberOfLines={2} className="flex-1">
                      {check.name} · {check.conclusion ?? check.status}
                    </Text>
                    {check.url ? (
                      <Icon icon={ExternalLink} size={16} color={uiColors.mutedForeground} />
                    ) : null}
                  </MotionSurface>
                )}
              </Pressable>
            ))
          )}
        </View>
      ) : null}

      {projectRowDetail.files.length > 0 ? (
        <View className="gap-2">
          <View className="-mx-4">
            <MobileTaskListHeader
              first={false}
              title={t('tasks.projectReviewPanels.changedFiles', 'Changed files')}
            />
          </View>
          {projectRowDetail.files.map((file) => (
            <View key={file.path} className="gap-1 rounded-md bg-fill p-2">
              <Pressable
                disabled={projectMutating}
                onPress={() => void toggleProjectGitHubFileExpansion(projectRowItem, file)}
              >
                {({ pressed }) => (
                  <MotionSurface
                    className="flex-row items-center justify-between gap-2 rounded-sm py-0.5"
                    style={pressFillStyle(pressed, uiColors.fillPressed)}
                  >
                    <Text variant="mono" tone="muted" className="min-w-0 flex-1">
                      {file.path}
                      {typeof file.additions === 'number' || typeof file.deletions === 'number'
                        ? ` · +${file.additions ?? 0} -${file.deletions ?? 0}`
                        : ''}
                    </Text>
                    <Text variant="footnote" tone="brand">
                      {expandedPrFilePath === file.path
                        ? t('tasks.projectReviewPanels.hideFile', 'Hide')
                        : t('tasks.projectReviewPanels.viewFile', 'View')}
                    </Text>
                  </MotionSurface>
                )}
              </Pressable>
              <View className="items-start">
                <Button
                  size="sm"
                  variant="secondary"
                  label={
                    file.viewerViewedState === 'VIEWED'
                      ? t('tasks.projectReviewPanels.markUnviewed', 'Mark unviewed')
                      : t('tasks.projectReviewPanels.markViewed', 'Mark viewed')
                  }
                  disabled={projectMutating || !projectRowDetail.pullRequestId}
                  onPress={() => void toggleProjectGitHubFileViewed(projectRowItem, file)}
                />
              </View>
              {expandedPrFilePath === file.path ? (
                <View className="mt-1 gap-1">
                  {prFileLoadingPath === file.path ? (
                    <Spinner />
                  ) : prFileContents[file.path]?.originalIsBinary ||
                    prFileContents[file.path]?.modifiedIsBinary ? (
                    <DetailMutedText>
                      {t('tasks.projectReviewPanels.binaryFile', 'Binary file.')}
                    </DetailMutedText>
                  ) : prFileContents[file.path] ? (
                    <GitHubPrFileDiff
                      filePath={file.path}
                      contents={prFileContents[file.path]}
                      commentDrafts={prFileCommentDrafts}
                      disabled={projectMutating}
                      onCommentDraftChange={(draftKey, next) =>
                        setPrFileCommentDrafts((current) => ({
                          ...current,
                          [draftKey]: next
                        }))
                      }
                      onSubmitComment={(line) =>
                        void addProjectGitHubFileReviewComment(projectRowItem, file, line)
                      }
                    />
                  ) : (
                    <DetailMutedText>
                      {t('tasks.projectReviewPanels.fileUnavailable', 'File contents unavailable.')}
                    </DetailMutedText>
                  )}
                </View>
              ) : null}
            </View>
          ))}
        </View>
      ) : null}
    </>
  ) : null
}
