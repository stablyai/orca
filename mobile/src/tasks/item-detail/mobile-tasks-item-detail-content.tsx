import type { ConnectionPresentationModel } from '../screen-state/use-mobile-tasks-connection-presentation'
import {
  getProviderChecksOutcome,
  summarizeProviderChecks
} from '../../../../src/shared/source-control/checks/provider-check-summary'
import { CircleCheck, FolderKanban, Gauge, ListChecks, Tag, Users } from 'lucide-react-native'
import { View } from '../../ui/primitives'
import type { UiIcon } from '../../ui/icon'
import { ListRow } from '../../ui/components/ListRow'
import { ListSection } from '../../ui/components/ListSection'
import { StatusBadge, type StatusTone } from '../../ui/components/Badge'
import { Spinner } from '../../ui/components/Progress'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import type { Translate } from '../../i18n/mobile-i18n'
import { MobileTaskListHeader } from '../task-list/mobile-task-row'
import { DetailErrorText, DetailMutedText, DetailSectionBody } from './mobile-tasks-detail-parts'
import { discussionSummary } from './mobile-tasks-item-comments'
import {
  renderMobileTasksItemBodyEditor,
  renderMobileTasksItemReviewPanel,
  renderMobileTasksItemFiles
} from './mobile-tasks-item-review-sections'
import { renderMobileTasksItemFieldEditors } from './mobile-tasks-item-field-editors'
import { MobileLoadErrorState } from '../../components/feedback/MobileStateView'
import type { DetailPayload, GitHubDetailCheck } from '../mobile-tasks-provider-detail-types'

export type MobileTasksDetailSubpage = 'checks' | 'subIssues'

/** What a PR's checks say in one word, from the shared summary the list row's tone also reads. */
function checksValue(
  checks: readonly GitHubDetailCheck[],
  t: Translate
): { text: string; tone?: StatusTone } {
  const summary = summarizeProviderChecks(checks)
  switch (getProviderChecksOutcome(summary)) {
    case 'failure':
      return {
        text: t('tasks.itemDetailContent.checksFailing', '{{count}} failing', {
          count: summary.failed - (summary.cancelled ?? 0)
        }),
        tone: 'danger'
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
        tone: 'success'
      }
    case 'neutral':
    case 'none':
      return { text: t('tasks.itemDetailContent.checksUnresolved', 'Unresolved') }
  }
}

type FactRow = {
  key: string
  icon: UiIcon
  title: string
  value: string
  // A status the value carries (checks failing or passed), as a soft badge.
  tone?: StatusTone
  onPress?: () => void
}

function factRows(
  payload: DetailPayload,
  isPullRequest: boolean,
  openSubpage: (page: MobileTasksDetailSubpage) => void,
  t: Translate
): FactRow[] {
  const rows: FactRow[] = []
  const assignees =
    payload.provider === 'github' || payload.provider === 'gitlab'
      ? payload.assignees
      : payload.assignee
        ? [payload.assignee]
        : []
  if (assignees.length > 0) {
    rows.push({
      key: 'assignees',
      icon: Users,
      title: t('tasks.itemDetailContent.assignees', 'Assignees'),
      value: assignees.join(', ')
    })
  }
  if (payload.labels.length > 0) {
    rows.push({
      key: 'labels',
      icon: Tag,
      title: t('tasks.itemDetailContent.labels', 'Labels'),
      value: payload.labels.join(', ')
    })
  }
  if (payload.provider === 'jira' && payload.priorityName) {
    rows.push({
      key: 'priority',
      icon: Gauge,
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
      icon: FolderKanban,
      title: t('tasks.itemDetailContent.project', 'Project'),
      value: project
    })
  }
  if (payload.provider === 'github' && isPullRequest && payload.checks.length > 0) {
    const checks = checksValue(payload.checks, t)
    rows.push({
      key: 'checks',
      icon: CircleCheck,
      title: t('tasks.itemDetailContent.checks', 'Checks'),
      value: checks.text,
      tone: checks.tone,
      onPress: () => openSubpage('checks')
    })
  }
  if (payload.provider === 'linear' && payload.children.length > 0) {
    rows.push({
      key: 'subIssues',
      icon: ListChecks,
      title: t('tasks.itemDetailContent.subIssues', 'Sub-issues'),
      value: String(payload.children.length),
      onPress: () => openSubpage('subIssues')
    })
  }
  return rows
}

/** The facts as one grouped list, then the description and the discussion. */
export function MobileTasksItemDetailContent({
  model,
  openSubpage
}: {
  model: ConnectionPresentationModel
  openSubpage: (page: MobileTasksDetailSubpage) => void
}) {
  const t = useMobileTranslation()
  const {
    actionItem,
    addHostedItemComment,
    addLinearComment,
    commentSendNotice,
    detailCommentGroups,
    detailError,
    detailLoading,
    detailPayload,
    itemCommentDraft,
    linearCommentDraft,
    mutatingStatus,
    renderCommentComposer,
    renderDetailCommentGroup,
    setDetailRefreshSeq,
    setItemCommentDraft,
    setLinearCommentDraft
  } = model
  if (!actionItem) {
    return null
  }
  if (detailLoading) {
    return (
      <View className="items-center py-6">
        <Spinner label={t('tasks.itemDetailContent.loading', 'Loading details…')} />
      </View>
    )
  }
  if (detailError) {
    return (
      <MobileLoadErrorState
        error={detailError}
        onRetry={() => setDetailRefreshSeq((current) => current + 1)}
      />
    )
  }
  if (!detailPayload) {
    return null
  }
  const isPullRequest =
    (actionItem.provider === 'github' && actionItem.source.type === 'pr') ||
    (actionItem.provider === 'gitlab' && actionItem.source.type === 'mr')
  const facts = factRows(detailPayload, isPullRequest, openSubpage, t)
  return (
    <>
      {facts.length > 0 ? (
        <ListSection variant="plain" className="pt-4">
          {facts.map((row) => (
            <ListRow
              key={row.key}
              leading={{ kind: 'icon', icon: row.icon }}
              title={row.title}
              value={row.tone ? undefined : row.value}
              trailing={row.tone ? <StatusBadge label={row.value} tone={row.tone} /> : undefined}
              accessibilityLabel={`${row.title}, ${row.value}`}
              navigates={row.onPress !== undefined}
              onPress={row.onPress}
            />
          ))}
        </ListSection>
      ) : null}

      <MobileTaskListHeader
        title={t('tasks.itemDetailContent.description', 'Description')}
        first={false}
      />
      <DetailSectionBody>{renderMobileTasksItemBodyEditor(model)}</DetailSectionBody>

      {renderMobileTasksItemFieldEditors(model)}
      {renderMobileTasksItemReviewPanel(model)}
      {renderMobileTasksItemFiles(model)}

      <MobileTaskListHeader
        first={false}
        title={t('tasks.itemDetailContent.discussion', 'Discussion')}
        trailing={
          detailPayload.comments.length > 0 ? String(detailPayload.comments.length) : undefined
        }
      />
      <DetailSectionBody>
        {detailPayload.comments.length === 0 ? (
          <DetailMutedText>{discussionSummary(t, detailPayload.comments.length)}</DetailMutedText>
        ) : (
          detailCommentGroups.map(renderDetailCommentGroup)
        )}
        {commentSendNotice ? <DetailErrorText>{commentSendNotice.text}</DetailErrorText> : null}
        {(detailPayload.provider === 'github' && actionItem.provider === 'github') ||
        (detailPayload.provider === 'gitlab' && actionItem.provider === 'gitlab')
          ? renderCommentComposer({
              value: itemCommentDraft,
              onChangeText: setItemCommentDraft,
              disabled: mutatingStatus,
              onSubmit: () => void addHostedItemComment(actionItem)
            })
          : null}
        {detailPayload.provider === 'linear' && actionItem.provider === 'linear'
          ? renderCommentComposer({
              value: linearCommentDraft,
              onChangeText: setLinearCommentDraft,
              disabled: mutatingStatus,
              onSubmit: () => void addLinearComment(actionItem)
            })
          : null}
      </DetailSectionBody>
    </>
  )
}
