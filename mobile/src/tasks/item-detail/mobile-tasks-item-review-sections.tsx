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
import { TextField } from '../../components/composer-input/TextField'
import { pressedStyle } from '../../theme/mobile-theme'
import { Pressable, Text, View, ActivityIndicator } from 'react-native'
import { MobileMarkdown } from '../../components/markdown/MobileMarkdown'
import { Check } from 'lucide-react-native'
import { detailPayloadBody } from '../mobile-tasks-provider-detail-types'
import { SectionHeader } from '../../components/list/ListGroup'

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
    styles,
    t
  } = model
  if (!actionItem || !detailPayload) {
    return null
  }
  if (detailPayload.provider === 'github' && detailPayload.bodyUnavailable) {
    return (
      <Text style={styles.detailMuted}>
        {t(
          'pullRequest.commentsSection.descriptionLoadFailed',
          'Could not load description. Tap refresh to try again.'
        )}
      </Text>
    )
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
      imageUrls={'imageUrls' in detailPayload ? detailPayload.imageUrls : undefined}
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
    colors,
    styles,
    t
  } = model
  if (!actionItem || !detailPayload) {
    return null
  }
  return SHOW_MOBILE_DETAIL_REVIEW_PANELS &&
    actionItem.provider === 'github' &&
    actionItem.source.type === 'pr' ? (
    <View>
      <SectionHeader
        title={t('tasks.itemReviewSections.reviewersTitle', 'Reviewers')}
        trailing={
          detailPayload.provider === 'github' ? getGitHubReviewSummary(detailPayload, t) : undefined
        }
      />
      <View style={styles.itemSectionBody}>
        {detailPayload.provider === 'github' ? (
          getGitHubReviewerRows(detailPayload, t).length === 0 ? (
            <Text style={styles.detailMuted}>
              {t('tasks.itemReviewSections.noReviewersRequested', 'No reviewers requested.')}
            </Text>
          ) : (
            getGitHubReviewerRows(detailPayload, t).map((reviewer) => (
              <View key={reviewer.login} style={styles.reviewerRow}>
                <View style={styles.reviewerAvatar}>
                  <Text style={styles.reviewerAvatarText}>
                    {reviewer.login.slice(0, 1).toUpperCase()}
                  </Text>
                </View>
                <View style={styles.reviewerInfo}>
                  <Text style={styles.reviewerName} numberOfLines={1}>
                    {reviewer.login}
                  </Text>
                  {reviewer.name ? (
                    <Text style={styles.reviewerMeta} numberOfLines={1}>
                      {reviewer.name}
                    </Text>
                  ) : null}
                </View>
                <Text style={styles.reviewerState}>{reviewer.stateLabel}</Text>
              </View>
            ))
          )
        ) : null}
        {itemAssignableUsersLoading ? (
          <View style={styles.detailLoadingInline}>
            <ActivityIndicator size="small" color={colors.textSecondary} />
            <Text style={styles.detailMuted}>
              {t('tasks.itemReviewSections.loadingReviewers', 'Loading reviewers...')}
            </Text>
          </View>
        ) : itemAssignableUsersError ? (
          <TasksErrorText
            model={model}
            style={styles.detailError}
            message={itemAssignableUsersError}
          />
        ) : itemReviewerCandidates.length === 0 ? (
          <Text style={styles.detailMuted}>
            {t('tasks.itemReviewSections.noReviewerSuggestions', 'No reviewer suggestions found.')}
          </Text>
        ) : (
          <View style={styles.chipRow}>
            {itemReviewerCandidates.map((user) => {
              const selected = itemSelectedReviewerLogins.has(user.login.trim().toLowerCase())
              return (
                <Pressable
                  key={user.login}
                  style={({ pressed }) => [
                    styles.detailChip,
                    selected ? styles.detailChipSelected : undefined,
                    pressed && pressedStyle
                  ]}
                  disabled={mutatingStatus || selected}
                  onPress={() => void requestGitHubReviewers(actionItem, [user.login])}
                >
                  <View style={styles.issueTypeChipContent}>
                    {selected ? <Check size={12} color={colors.accentBlue} /> : null}
                    <Text style={styles.detailChipText}>{user.login}</Text>
                  </View>
                </Pressable>
              )
            })}
          </View>
        )}
        <TextField
          value={itemReviewersDraft}
          onChangeText={setItemReviewersDraft}
          placeholder={t('tasks.itemReviewSections.reviewersPlaceholder', 'Request reviewers')}
          autoCapitalize="none"
        />
        <Pressable
          style={({ pressed }) => [styles.inlineSaveButton, pressed && pressedStyle]}
          disabled={mutatingStatus || splitReviewerList(itemReviewersDraft).length === 0}
          onPress={() => void requestGitHubReviewers(actionItem)}
        >
          <Text style={styles.inlineSaveText}>
            {t('tasks.itemReviewSections.requestReview', 'Request review')}
          </Text>
        </Pressable>
      </View>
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
    colors,
    styles,
    t
  } = model
  if (!actionItem || !detailPayload) {
    return null
  }
  return SHOW_MOBILE_DETAIL_REVIEW_PANELS &&
    detailPayload.provider === 'github' &&
    detailPayload.files.length > 0 ? (
    <View>
      <SectionHeader title={t('tasks.itemReviewSections.changedFilesTitle', 'Changed files')} />
      <View style={styles.itemSectionBody}>
        {detailPayload.files.map((file) =>
          actionItem.provider === 'github' && actionItem.source.type === 'pr' ? (
            <View key={file.path} style={styles.fileCard}>
              <Pressable
                style={({ pressed }) => [
                  styles.fileActionRow,
                  pressed && { backgroundColor: colors.translucentFill }
                ]}
                disabled={mutatingStatus}
                onPress={() => void toggleGitHubFileExpansion(actionItem, file)}
              >
                <Text style={styles.detailLine}>
                  {file.path}
                  {typeof file.additions === 'number' || typeof file.deletions === 'number'
                    ? ` · +${file.additions ?? 0} -${file.deletions ?? 0}`
                    : ''}
                </Text>
                <Text style={styles.detailSectionMeta}>
                  {expandedPrFilePath === file.path
                    ? t('tasks.itemReviewSections.hideFile', 'Hide')
                    : t('tasks.itemReviewSections.viewFile', 'View')}
                </Text>
              </Pressable>
              <Pressable
                style={({ pressed }) => [styles.inlineSaveButtonCompact, pressed && pressedStyle]}
                disabled={mutatingStatus || !detailPayload.pullRequestId}
                onPress={() => void toggleGitHubFileViewed(actionItem, file)}
              >
                <Text style={styles.inlineSaveText}>
                  {file.viewerViewedState === 'VIEWED'
                    ? t('tasks.itemReviewSections.markUnviewed', 'Mark unviewed')
                    : t('tasks.itemReviewSections.markViewed', 'Mark viewed')}
                </Text>
              </Pressable>
              {expandedPrFilePath === file.path ? (
                <View style={styles.filePreview}>
                  {prFileLoadingPath === file.path ? (
                    <ActivityIndicator size="small" color={colors.textSecondary} />
                  ) : prFileContents[file.path]?.originalIsBinary ||
                    prFileContents[file.path]?.modifiedIsBinary ? (
                    <Text style={styles.detailMuted}>
                      {t('tasks.itemReviewSections.binaryFile', 'Binary file.')}
                    </Text>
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
                    <Text style={styles.detailMuted}>
                      {t(
                        'tasks.itemReviewSections.fileContentsUnavailable',
                        'File contents unavailable.'
                      )}
                    </Text>
                  )}
                </View>
              ) : null}
            </View>
          ) : (
            <Text key={file.path} style={styles.detailLine}>
              {file.path}
              {typeof file.additions === 'number' || typeof file.deletions === 'number'
                ? ` · +${file.additions ?? 0} -${file.deletions ?? 0}`
                : ''}
            </Text>
          )
        )}
      </View>
    </View>
  ) : null
}
