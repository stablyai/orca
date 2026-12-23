import type { HostedReviewMergeTone } from '#shared/github/pull-requests/merge/pull-request-merge-state'
import type { Translate } from '../../i18n/mobile-i18n'
import type { MobilePalette } from '../../theme/mobile-theme'
import {
  getGitHubMergeChip,
  getGitLabMergeChip,
  getHostedReviewSignalTone
} from '../hosted-review/mobile-hosted-check-status'
import type { TaskItem } from '../mobile-tasks-project-workspace-types'
import type { TaskWorkspace } from '../task-workspaces/task-workspaces'
import type { TaskSection } from './task-streams'

function toneColor(tone: HostedReviewMergeTone, colors: MobilePalette): string {
  switch (tone) {
    case 'success':
      return colors.statusGreen
    case 'warning':
      return colors.agentQuestionText
    case 'danger':
      return colors.statusRed
    case 'neutral':
      return colors.textSecondary
  }
}

type ReviewStatus = { text: string; color: string }

/** The one word an open review leads with: what blocks it or what's next, in its tone. */
function reviewStatus(item: TaskItem, t: Translate, colors: MobilePalette): ReviewStatus | null {
  if (item.provider === 'gitea') {
    return item.source.draft && item.source.state === 'open'
      ? { text: t('tasks.row.draft', 'Draft'), color: colors.textMuted }
      : null
  }
  const review =
    item.provider === 'github' && item.source.type === 'pr'
      ? { source: item.source, chip: getGitHubMergeChip(t, item.source) }
      : item.provider === 'gitlab' && item.source.type === 'mr'
        ? { source: item.source, chip: getGitLabMergeChip(t, item.source) }
        : null
  // A merged or closed one's icon says so.
  if (!review || review.source.state === 'merged' || review.source.state === 'closed') {
    return null
  }
  if (review.source.state === 'draft') {
    return { text: t('tasks.row.draft', 'Draft'), color: colors.textMuted }
  }
  if (review.chip) {
    return { text: review.chip.label, color: toneColor(review.chip.tone, colors) }
  }
  // List reads often carry no merge metadata; checks and the review still say what's next.
  if (getHostedReviewSignalTone(review.source, 'checks') === 'danger') {
    return {
      text: t('auto.components.github.pr.merge.state.87fa36ac83', 'Checks failed'),
      color: colors.statusRed
    }
  }
  return review.source.reviewDecision === 'APPROVED'
    ? { text: t('tasks.row.approved', 'Approved'), color: colors.statusGreen }
    : null
}

/** Where a task lives, as its own tool names it. */
export function taskReference(item: TaskItem): string {
  switch (item.provider) {
    case 'linear':
      return item.source.identifier
    case 'jira':
      return item.source.key
    default:
      return item.subtitle
  }
}

/** Who asks for a review, as its row names them. */
export function taskReviewAuthor(item: TaskItem): string | null | undefined {
  return item.provider === 'github' || item.provider === 'gitlab'
    ? item.source.author
    : item.provider === 'gitlabTodo'
      ? item.source.authorUsername
      : null
}

/** The line under a title: what an agent is doing with it, else a review's state and where it lives. */
export function taskRowLine(
  item: TaskItem,
  context: { workspace: TaskWorkspace | null; section?: TaskSection; details?: string },
  t: Translate,
  colors: MobilePalette
): { lead?: ReviewStatus; text: string } {
  const { workspace, section, details } = context
  if (workspace?.agent === 'needs-you') {
    return { text: t('tasks.row.needsYou', 'Needs you') }
  }
  if (workspace?.agent === 'working') {
    return {
      text: t('tasks.row.workingIn', 'Working in {{project}}', { project: workspace.project })
    }
  }
  const reference = taskReference(item)
  if (section === 'review') {
    return { text: [reference, taskReviewAuthor(item)].filter(Boolean).join(' · ') }
  }
  return {
    lead: reviewStatus(item, t, colors) ?? undefined,
    text: [reference, details].filter(Boolean).join(' · ')
  }
}
