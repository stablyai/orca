import type { ConnectionPresentationModel } from '../screen-state/use-mobile-tasks-connection-presentation'
import { TasksErrorText } from './mobile-tasks-error-text'
import {
  SHOW_MOBILE_DETAIL_METADATA_EDITORS,
  SHOW_MOBILE_DETAIL_REVIEW_PANELS
} from '../task-list/mobile-tasks-options'
import {
  getGitHubReviewSummary,
  getGitHubReviewerRows
} from '../hosted-review/mobile-tasks-hosted-review'
import { splitReviewerList } from './mobile-tasks-reviewer-linear'
import { GitHubPrFileDiff } from '../hosted-review/MobileTasksPrFileDiff'
import { MessageBox } from '../../components/composer-input/MessageBox'
import { TextField } from '../../ui/components/TextField'
import { Button } from '../../ui/components/Button'
import { Avatar } from '../../ui/components/Avatar'
import { Text } from '../../ui/components/Text'
import { Spinner } from '../../ui/components/Progress'
import { MotionSurface, Pressable, View } from '../../ui/primitives'
import { pressFillStyle } from '../../ui/press'
import { MobileMarkdown } from '../../components/markdown/MobileMarkdown'
import { detailPayloadBody } from '../mobile-tasks-provider-detail-types'
import { MobileTaskListHeader } from '../task-list/mobile-task-row'
import {
  DetailChipRow,
  DetailLoading,
  DetailMutedText,
  DetailSectionBody,
  DetailToggleChip
} from './mobile-tasks-detail-parts'

export function renderMobileTasksItemBodyEditor(model: ConnectionPresentationModel) {
  const {
    actionItem,
    detailPayload,
    itemBodyDraft,
    mutatingStatus,
    setItemBodyDraft,
    updateGitHubIssueMetadata,
    updateGitHubPullRequestMetadata,
    updateGitLabIssueMetadata,
    t
  } = model
  if (!actionItem || !detailPayload) {
    return null
  }
  return SHOW_MOBILE_DETAIL_METADATA_EDITORS &&
    ((actionItem.provider === 'github' &&
      detailPayload.provider === 'github' &&
      (actionItem.source.type === 'issue' || actionItem.source.type === 'pr')) ||
      (actionItem.provider === 'gitlab' &&
        detailPayload.provider === 'gitlab' &&
        (actionItem.source.type === 'issue' || actionItem.source.type === 'mr'))) ? (
    <>
      <MessageBox
        value={itemBodyDraft}
        onChangeText={setItemBodyDraft}
        placeholder={t('tasks.itemReviewSections.descriptionPlaceholder', 'Description')}
        canSend={!mutatingStatus && itemBodyDraft !== detailPayload.body}
        sendAccessibilityLabel={t('tasks.itemReviewSections.saveDescription', 'Save description')}
        onSend={() => {
          if (actionItem.provider === 'github' && actionItem.source.type === 'pr') {
            void updateGitHubPullRequestMetadata(actionItem, {
              body: itemBodyDraft
            })
            return
          }
          if (actionItem.provider === 'github' && actionItem.source.type === 'issue') {
            void updateGitHubIssueMetadata(actionItem, {
              body: itemBodyDraft
            })
            return
          }
          if (
            actionItem.provider === 'gitlab' &&
            (actionItem.source.type === 'issue' || actionItem.source.type === 'mr')
          ) {
            void updateGitLabIssueMetadata(actionItem, {
              body: itemBodyDraft
            })
          }
        }}
      />
      <MobileMarkdown
        content={itemBodyDraft}
        autoLoadRemoteImages
        fallback={t('tasks.itemReviewSections.noDescription', 'No description.')}
      />
    </>
  ) : (
    <MobileMarkdown
      content={detailPayloadBody(detailPayload)}
      autoLoadRemoteImages
      fallback={t('tasks.itemReviewSections.noDescription', 'No description.')}
    />
  )
}

export function renderMobileTasksItemReviewPanel(model: ConnectionPresentationModel) {
  const {
    actionItem,
    detailPayload,
    itemAssignableUsersError,
    itemAssignableUsersLoading,
    itemReviewerCandidates,
    itemReviewersDraft,
    itemSelectedReviewerLogins,
    mutatingStatus,
    requestGitHubReviewers,
    setItemReviewersDraft,
    t
  } = model
  if (!actionItem || !detailPayload) {
    return null
  }
  return SHOW_MOBILE_DETAIL_REVIEW_PANELS &&
    actionItem.provider === 'github' &&
    actionItem.source.type === 'pr' ? (
    <View>
      <MobileTaskListHeader
        first={false}
        title={t('tasks.itemReviewSections.reviewersTitle', 'Reviewers')}
        trailing={
          detailPayload.provider === 'github' ? getGitHubReviewSummary(detailPayload) : undefined
        }
      />
      <DetailSectionBody>
        {detailPayload.provider === 'github' ? (
          getGitHubReviewerRows(detailPayload).length === 0 ? (
            <DetailMutedText>
              {t('tasks.itemReviewSections.noReviewersRequested', 'No reviewers requested.')}
            </DetailMutedText>
          ) : (
            getGitHubReviewerRows(detailPayload).map((reviewer) => (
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
          )
        ) : null}
        {itemAssignableUsersLoading ? (
          <DetailLoading
            label={t('tasks.itemReviewSections.loadingReviewers', 'Loading reviewers...')}
          />
        ) : itemAssignableUsersError ? (
          <TasksErrorText model={model} message={itemAssignableUsersError} />
        ) : itemReviewerCandidates.length === 0 ? (
          <DetailMutedText>
            {t('tasks.itemReviewSections.noReviewerSuggestions', 'No reviewer suggestions found.')}
          </DetailMutedText>
        ) : (
          <DetailChipRow>
            {itemReviewerCandidates.map((user) => {
              const selected = itemSelectedReviewerLogins.has(user.login.trim().toLowerCase())
              return (
                <DetailToggleChip
                  key={user.login}
                  label={user.login}
                  selected={selected}
                  disabled={mutatingStatus || selected}
                  onPress={() => void requestGitHubReviewers(actionItem, [user.login])}
                />
              )
            })}
          </DetailChipRow>
        )}
        <TextField
          value={itemReviewersDraft}
          onChangeText={setItemReviewersDraft}
          label={t('tasks.itemReviewSections.reviewersPlaceholder', 'Request reviewers')}
          autoCapitalize="none"
        />
        <View className="items-start">
          <Button
            size="sm"
            variant="secondary"
            label={t('tasks.itemReviewSections.requestReview', 'Request review')}
            disabled={mutatingStatus || splitReviewerList(itemReviewersDraft).length === 0}
            onPress={() => void requestGitHubReviewers(actionItem)}
          />
        </View>
      </DetailSectionBody>
    </View>
  ) : null
}

export function renderMobileTasksItemFiles(model: ConnectionPresentationModel) {
  const {
    actionItem,
    addGitHubFileReviewComment,
    detailPayload,
    expandedPrFilePath,
    mutatingStatus,
    prFileCommentDrafts,
    prFileContents,
    prFileLoadingPath,
    setPrFileCommentDrafts,
    toggleGitHubFileExpansion,
    toggleGitHubFileViewed,
    uiColors,
    t
  } = model
  if (!actionItem || !detailPayload) {
    return null
  }
  return SHOW_MOBILE_DETAIL_REVIEW_PANELS &&
    detailPayload.provider === 'github' &&
    detailPayload.files.length > 0 ? (
    <View>
      <MobileTaskListHeader
        title={t('tasks.itemReviewSections.changedFilesTitle', 'Changed files')}
        first={false}
      />
      <DetailSectionBody>
        {detailPayload.files.map((file) =>
          actionItem.provider === 'github' && actionItem.source.type === 'pr' ? (
            <View key={file.path} className="gap-1 rounded-md bg-fill p-2">
              <Pressable
                disabled={mutatingStatus}
                onPress={() => void toggleGitHubFileExpansion(actionItem, file)}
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
                        ? t('tasks.itemReviewSections.hideFile', 'Hide')
                        : t('tasks.itemReviewSections.viewFile', 'View')}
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
                      ? t('tasks.itemReviewSections.markUnviewed', 'Mark unviewed')
                      : t('tasks.itemReviewSections.markViewed', 'Mark viewed')
                  }
                  disabled={mutatingStatus || !detailPayload.pullRequestId}
                  onPress={() => void toggleGitHubFileViewed(actionItem, file)}
                />
              </View>
              {expandedPrFilePath === file.path ? (
                <View className="mt-1 gap-1">
                  {prFileLoadingPath === file.path ? (
                    <Spinner />
                  ) : prFileContents[file.path]?.originalIsBinary ||
                    prFileContents[file.path]?.modifiedIsBinary ? (
                    <DetailMutedText>
                      {t('tasks.itemReviewSections.binaryFile', 'Binary file.')}
                    </DetailMutedText>
                  ) : prFileContents[file.path] ? (
                    <GitHubPrFileDiff
                      filePath={file.path}
                      contents={prFileContents[file.path]}
                      commentDrafts={prFileCommentDrafts}
                      disabled={mutatingStatus}
                      onCommentDraftChange={(draftKey, next) =>
                        setPrFileCommentDrafts((current) => ({
                          ...current,
                          [draftKey]: next
                        }))
                      }
                      onSubmitComment={(line) =>
                        void addGitHubFileReviewComment(actionItem, file, line)
                      }
                    />
                  ) : (
                    <DetailMutedText>
                      {t(
                        'tasks.itemReviewSections.fileContentsUnavailable',
                        'File contents unavailable.'
                      )}
                    </DetailMutedText>
                  )}
                </View>
              ) : null}
            </View>
          ) : (
            <Text key={file.path} variant="mono" tone="muted">
              {file.path}
              {typeof file.additions === 'number' || typeof file.deletions === 'number'
                ? ` · +${file.additions ?? 0} -${file.deletions ?? 0}`
                : ''}
            </Text>
          )
        )}
      </DetailSectionBody>
    </View>
  ) : null
}
