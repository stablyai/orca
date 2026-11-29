import { useMemo, useState, type ReactNode } from 'react'
import type { ConnectionPresentationModel } from '../screen-state/use-mobile-tasks-connection-presentation'
import {
  getProviderChecksOutcome,
  summarizeProviderChecks
} from '#shared/source-control/checks/provider-check-summary'
import { Text, View } from 'react-native'
import { CircleCheck, FolderKanban, Gauge, ListChecks, Tag, Users } from 'lucide-react-native'
import { spacing, type MobilePalette } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import type { Translate } from '../../i18n/mobile-i18n'
import { stylesSheet as legacyStylesSheet } from '../mobile-tasks-legacy-styles'
import { discussionSummary, groupDetailComments } from './mobile-tasks-item-comments'
import { hasUnreadComments } from './kept-task-detail'
import { isReviewItem, rowDetail } from './mobile-tasks-item-mapping'
import { ArrivalFade } from '../../components/motion/ArrivalFade'
import { MessageBox } from '../../components/composer-input/MessageBox'
import { useKeyboardPersistingTaps } from '../../platform/keyboard/keyboard-persisting-taps'
import type { ActionableTaskItem } from '../mobile-tasks-project-workspace-types'
import {
  LIST_LEADING_INSET,
  ListGroup,
  ListRow,
  SectionHeader
} from '../../components/list/ListGroup'
import {
  MobileLoadErrorState,
  MobileStateButton,
  MobileStateView
} from '../../components/feedback/MobileStateView'
import { MobileOfflineState } from '../../components/host-connection/MobileOfflineState'
import { useCalmConnectionState } from '../../transport/connection/calm-connection-state'
import {
  detailPayloadBody,
  type DetailPayload,
  type GitHubDetailCheck
} from '../mobile-tasks-provider-detail-types'
import { MobileMarkdown } from '../../components/markdown/MobileMarkdown'

export type MobileTasksDetailSubpage = 'checks' | 'subIssues'

/** What a PR's checks say in one word, from the shared summary the list row's tone also reads. */
function checksValue(
  checks: readonly GitHubDetailCheck[],
  t: Translate,
  colors: MobilePalette
): { text: string; color?: string } {
  const summary = summarizeProviderChecks(checks)
  switch (getProviderChecksOutcome(summary)) {
    case 'failure':
      return {
        text: t('tasks.itemDetailContent.checksFailing', '{{count}} failing', {
          count: summary.failed - (summary.cancelled ?? 0)
        }),
        color: colors.statusRed
      }
    case 'pending':
      return {
        text: t('tasks.itemDetailContent.checksPending', '{{count}} pending', {
          count: summary.pending
        })
      }
    case 'cancelled':
      return { text: t('tasks.itemDetailContent.checksCancelled', 'Cancelled') }
    case 'success':
      return {
        text: t('tasks.itemDetailContent.checksPassed', 'All passed'),
        color: colors.statusGreen
      }
    case 'neutral':
    case 'none':
      return { text: t('tasks.itemDetailContent.checksUnresolved', 'Unresolved') }
  }
}

type FactRow = {
  key: string
  icon: ReactNode
  title: string
  value: string
  valueColor?: string
  onPress?: () => void
}

function factRows(
  payload: DetailPayload,
  isPullRequest: boolean,
  openSubpage: (page: MobileTasksDetailSubpage) => void,
  t: Translate,
  colors: MobilePalette
): FactRow[] {
  const icon = (Icon: typeof Users) => (
    <Icon size={18} color={colors.textSecondary} strokeWidth={2} />
  )
  const rows: FactRow[] = []
  const assignees =
    payload.provider === 'github' || payload.provider === 'gitlab' || payload.provider === 'gitea'
      ? payload.assignees
      : payload.assignee
        ? [payload.assignee]
        : []
  if (assignees.length > 0) {
    rows.push({
      key: 'assignees',
      icon: icon(Users),
      title: t('tasks.itemDetailContent.assignees', 'Assignees'),
      value: assignees.join(', ')
    })
  }
  if (payload.labels.length > 0) {
    rows.push({
      key: 'labels',
      icon: icon(Tag),
      title: t('tasks.itemDetailContent.labels', 'Labels'),
      value: payload.labels.join(', ')
    })
  }
  if (payload.provider === 'jira' && payload.priorityName) {
    rows.push({
      key: 'priority',
      icon: icon(Gauge),
      title: t('tasks.itemDetailContent.priority', 'Priority'),
      value: payload.priorityName
    })
  }
  const project =
    payload.provider === 'linear'
      ? payload.project?.name
      : payload.provider === 'jira'
        ? payload.projectName
        : undefined
  if (project) {
    rows.push({
      key: 'project',
      icon: icon(FolderKanban),
      title: t('tasks.itemDetailContent.project', 'Project'),
      value: project
    })
  }
  if (
    (payload.provider === 'github' || payload.provider === 'gitea') &&
    isPullRequest &&
    payload.checks.length > 0
  ) {
    const checks = checksValue(payload.checks, t, colors)
    rows.push({
      key: 'checks',
      icon: icon(CircleCheck),
      title: t('tasks.itemDetailContent.checks', 'Checks'),
      value: checks.text,
      valueColor: checks.color,
      onPress: () => openSubpage('checks')
    })
  }
  if (payload.provider === 'linear' && payload.children.length > 0) {
    rows.push({
      key: 'subIssues',
      icon: icon(ListChecks),
      title: t('tasks.itemDetailContent.subIssues', 'Sub-issues'),
      value: String(payload.children.length),
      onPress: () => openSubpage('subIssues')
    })
  }
  return rows
}

/** The facts as one grouped list, then the description and the discussion. What the row knows shows at once. */
export function MobileTasksItemDetailContent({
  model,
  item,
  detail,
  openSubpage
}: {
  model: ConnectionPresentationModel
  item: ActionableTaskItem
  /** Null until it is read for the first time. */
  detail: DetailPayload | null
  openSubpage: (page: MobileTasksDetailSubpage) => void
}) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const legacyStyles = useThemedStyles(legacyStylesSheet)
  const t = useMobileTranslation()
  const { connState, detailError, lastConnectedAt, requestDetailRefresh, taskUiReady } = model
  // A short drop shows as loading, as everywhere.
  const out = useCalmConnectionState(connState, lastConnectedAt) !== 'connected' && !taskUiReady
  const known = detail ?? rowDetail(item)
  // Details that were here as the page opened just show; ones it waited for fade in.
  const [waited] = useState(detail === null)
  const [bodyWaited] = useState(waited && !detailPayloadBody(known))
  const facts = factRows(known, isReviewItem(item), openSubpage, t, colors)
  return (
    <>
      {facts.length > 0 ? (
        <ListGroup separatorInset={LIST_LEADING_INSET} style={styles.group}>
          {facts.map((row) => (
            <ListRow
              key={row.key}
              leading={row.icon}
              title={row.title}
              value={row.value}
              valueColor={row.valueColor}
              navigates={row.onPress !== undefined}
              onPress={row.onPress}
            />
          ))}
        </ListGroup>
      ) : null}
      {detail || !bodyWaited ? (
        <ArrivalFade animate={bodyWaited}>
          <SectionHeader title={t('tasks.itemDetailContent.description', 'Description')} />
          <View style={styles.body}>
            {known.provider === 'github' && known.bodyUnavailable ? (
              <Text style={legacyStyles.detailMuted}>
                {t(
                  'pullRequest.commentsSection.descriptionLoadFailed',
                  'Could not load description. Tap refresh to try again.'
                )}
              </Text>
            ) : (
              <MobileMarkdown
                content={detailPayloadBody(known)}
                autoLoadRemoteImages
                imageUrls={'imageUrls' in known ? known.imageUrls : undefined}
                fallback={t('tasks.itemReviewSections.noDescription', 'No description.')}
              />
            )}
          </View>
        </ArrivalFade>
      ) : null}
      {detail ? (
        <ArrivalFade animate={waited}>
          <Discussion model={model} item={item} detail={detail} />
        </ArrivalFade>
      ) : out ? (
        <MobileOfflineState />
      ) : detailError ? (
        <MobileLoadErrorState
          error={detailError}
          // Retry is the user's act, read like Refresh (it may start a stopped WSL distro).
          onRetry={requestDetailRefresh}
        />
      ) : (
        <MobileStateView loading title={t('tasks.itemDetailContent.loading', 'Loading details…')} />
      )}
    </>
  )
}

function Discussion({
  model,
  item,
  detail
}: {
  model: ConnectionPresentationModel
  item: ActionableTaskItem
  detail: DetailPayload
}) {
  const styles = useThemedStyles(stylesSheet)
  const legacyStyles = useThemedStyles(legacyStylesSheet)
  const t = useMobileTranslation()
  const { comments } = detail
  const groups = useMemo(() => groupDetailComments(comments), [comments])
  return (
    <>
      <SectionHeader
        title={t('tasks.itemDetailContent.discussion', 'Discussion')}
        trailing={comments.length > 0 ? String(comments.length) : undefined}
      />
      <View style={styles.body}>
        {groups.map(model.renderDetailCommentGroup)}
        {hasUnreadComments(item, detail) ? (
          <View style={styles.unread}>
            <Text style={legacyStyles.detailMuted}>
              {t('pullRequest.commentsSection.commentsLoadFailedRetry', 'Could not load comments.')}
            </Text>
            <MobileStateButton
              inRow
              label={t('common.retry', 'Retry')}
              disabled={model.detailLoading || !model.taskUiReady}
              onPress={model.requestDetailRefresh}
            />
          </View>
        ) : comments.length === 0 ? (
          <Text style={legacyStyles.detailMuted}>{discussionSummary(t, 0)}</Text>
        ) : null}
      </View>
    </>
  )
}

/** The open item's comment, written at the end of its page; Jira's are read only. */
export function TaskCommentBox({
  model,
  item,
  onSend
}: {
  model: ConnectionPresentationModel
  item: ActionableTaskItem
  onSend: () => void
}) {
  const styles = useThemedStyles(stylesSheet)
  const legacyStyles = useThemedStyles(legacyStylesSheet)
  const t = useMobileTranslation()
  const keepsKeyboard = useKeyboardPersistingTaps('always')
  if (item.provider === 'jira') {
    return null
  }
  return (
    <View ref={keepsKeyboard} style={styles.commentBox}>
      {model.commentSendNotice ? (
        <Text style={legacyStyles.detailError}>{model.commentSendNotice}</Text>
      ) : null}
      <MessageBox
        value={model.itemCommentText}
        onChangeText={model.setItemCommentText}
        placeholder={t('tasks.detailCommentRenderers.commentPlaceholder', 'Add a comment')}
        onSend={() => {
          onSend()
          void (item.provider === 'linear'
            ? model.addLinearComment(item)
            : model.addHostedItemComment(item))
        }}
        // Typing goes on through an outage; sending waits for the computer.
        canSend={
          model.taskUiReady && !model.mutatingStatus && model.itemCommentText.trim().length > 0
        }
        sendAccessibilityLabel={t('tasks.detailCommentRenderers.sendComment', 'Send comment')}
      />
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  group: { backgroundColor: colors.bgPanel, marginTop: spacing.lg },
  body: { paddingHorizontal: spacing.lg, gap: spacing.sm },
  unread: { alignItems: 'flex-start', gap: spacing.sm },
  commentBox: { paddingHorizontal: spacing.lg, paddingTop: spacing.sm, gap: spacing.sm }
}))
