// Words for the states the server computes (DESIGN 3). The client never derives a phase; it names
// the one it was sent, and an unknown value reads neutrally.
import type { Translate } from '@/i18n/use-translate'
import type {
  PublicationView,
  RunDetail,
  RunSummary,
  TaskView
} from '../../../../shared/cloud-bots/cloud-bots-run-wire'
import type { NeedsYouItem } from '../../../../shared/cloud-bots/cloud-bots-conversation-wire'
import type { MergeIntentView } from '../../../../shared/cloud-bots/cloud-bots-merge-wire'
import { isTerminalPhase } from './cloud-bot-run-actions'

export type CloudBotTone = 'neutral' | 'working' | 'attention' | 'done' | 'failed'

export function cloudBotPhaseLabel(phase: RunSummary['phase'], t: Translate): string {
  switch (phase) {
    case 'queued':
      return t('cloudBots.phase.queued', 'Queued')
    case 'provisioning':
      return t('cloudBots.phase.provisioning', 'Starting')
    case 'working':
      return t('cloudBots.phase.working', 'Working')
    case 'waiting_capacity':
      return t('cloudBots.phase.waitingCapacity', 'Waiting')
    case 'waiting_host':
      return t('cloudBots.phase.waitingHost', 'Waiting for your computer')
    case 'needs_you':
      return t('cloudBots.phase.needsYou', 'Needs you')
    case 'publishing':
      return t('cloudBots.phase.publishing', 'Opening PR')
    case 'waiting_merge':
      return t('cloudBots.phase.waitingMerge', 'Waiting to merge')
    case 'waiting_review':
      return t('cloudBots.phase.waitingReview', 'PR open, waiting for review')
    case 'finished':
      return t('cloudBots.phase.finished', 'Finished')
    case 'failed':
      return t('cloudBots.phase.failed', 'Failed')
    case 'stopped':
      return t('cloudBots.phase.stopped', 'Stopped')
    case 'delivery_failed':
      return t('cloudBots.phase.deliveryFailed', 'Reply not delivered')
    case 'unknown':
      return t('cloudBots.phase.unknown', 'Updating')
  }
}

export function cloudBotPhaseTone(phase: RunSummary['phase']): CloudBotTone {
  switch (phase) {
    case 'provisioning':
    case 'working':
    case 'publishing':
      return 'working'
    case 'needs_you':
    case 'delivery_failed':
      return 'attention'
    case 'finished':
      return 'done'
    case 'failed':
      return 'failed'
    case 'queued':
    case 'waiting_capacity':
    case 'waiting_host':
    case 'waiting_merge':
    case 'waiting_review':
    case 'stopped':
    case 'unknown':
      return 'neutral'
  }
}

/** Why a run waits (DESIGN 3.1), or null when the reason says nothing the phase doesn't. */
export function cloudBotWaitCopy(reason: string | null | undefined, t: Translate): string | null {
  if (!reason) {
    return null
  }
  if (reason.startsWith('task:')) {
    return t('cloudBots.wait.task', 'Waiting for task {{task}}', { task: reason.slice(5) })
  }
  switch (reason) {
    case 'capacity':
      return t('cloudBots.wait.capacity', 'Waiting for a free Orca Cloud machine')
    case 'budget':
      return t('cloudBots.wait.budget', 'Paused at the bot’s spend limit')
    case 'agent_login_needed':
      return t('cloudBots.wait.agentLogin', 'Waiting for a new agent login')
    case 'question':
      return t('cloudBots.wait.question', 'Waiting for an answer')
    case 'review':
      return t('cloudBots.wait.review', 'Waiting for approval')
    case 'no_reviewer':
      return t('cloudBots.wait.noReviewer', 'No one can approve this run')
    case 'blocker':
      return t('cloudBots.wait.blocker', 'Blocked')
    case 'host':
      return t('cloudBots.wait.host', 'Waiting for your computer')
    case 'checks':
      return t('cloudBots.wait.checks', 'Waiting for GitHub checks')
    default:
      return null
  }
}

export function cloudBotTaskStateLabel(state: TaskView['state'], t: Translate): string {
  switch (state) {
    case 'planned':
    case 'ready':
      return t('cloudBots.task.planned', 'Planned')
    case 'dispatched':
      return t('cloudBots.task.dispatched', 'Starting')
    case 'running':
      return t('cloudBots.task.running', 'Running')
    case 'succeeded':
      return t('cloudBots.task.succeeded', 'Done')
    case 'no_code':
      return t('cloudBots.task.noCode', 'No code changes')
    case 'blocked':
      return t('cloudBots.task.blocked', 'Blocked')
    case 'failed':
      return t('cloudBots.task.failed', 'Failed')
    case 'cancelled':
      return t('cloudBots.task.cancelled', 'Cancelled')
    case 'unknown':
      return t('cloudBots.task.unknown', 'Updating')
  }
}

/** One line for a publication and its merge, as GitHub last reported them (DESIGN 7.8). */
export function cloudBotPublicationCopy(publication: PublicationView, t: Translate): string {
  const pr = publication.prNumber
    ? t('cloudBots.pub.prNumber', 'PR #{{number}}', { number: publication.prNumber })
    : t('cloudBots.pub.pr', 'Pull request')
  const intent = publication.mergeIntents?.[0]
  if (intent) {
    const merge = cloudBotMergeIntentCopy(intent, pr, t)
    if (merge) {
      return merge
    }
  }
  switch (publication.state) {
    case 'claimed':
    case 'writing':
      return t('cloudBots.pub.writing', 'Opening a pull request')
    case 'created':
      return publication.prState === 'draft'
        ? t('cloudBots.pub.createdDraft', 'Opened draft {{pr}}', { pr })
        : t('cloudBots.pub.created', 'Opened {{pr}}', { pr })
    case 'updated':
      return t('cloudBots.pub.updated', 'Updated {{pr}}', { pr })
    case 'existing':
      return t('cloudBots.pub.existing', '{{pr}} already had this change', { pr })
    case 'closed_existing':
      return t('cloudBots.pub.closedExisting', '{{pr}} was closed on GitHub', { pr })
    case 'head_mismatch':
      return t('cloudBots.pub.headMismatch', 'The branch moved before the PR opened')
    case 'fenced':
      return t('cloudBots.pub.fenced', 'Not published: the run was stopped or taken over')
    case 'uncertain':
      return t('cloudBots.pub.uncertain', 'Unknown whether the PR opened')
    case 'unknown':
      return pr
  }
}

/** A merge intent's state (DESIGN 7.6), or null when the PR line says enough. */
export function cloudBotMergeIntentCopy(
  intent: MergeIntentView,
  pr: string,
  t: Translate
): string | null {
  switch (intent.state) {
    case 'pending':
      return t('cloudBots.merge.pending', '{{pr}} merges when checks pass', { pr })
    case 'submitting':
      return t('cloudBots.merge.submitting', 'Merging {{pr}}', { pr })
    case 'queued':
      return t('cloudBots.merge.queued', '{{pr}} is in the merge queue', { pr })
    case 'merged':
      return t('cloudBots.merge.merged', '{{pr}} merged', { pr })
    case 'blocked':
      // The blockers are listed under the PR line.
      return t('cloudBots.merge.blockedYet', '{{pr}} can’t merge yet', { pr })
    case 'head_changed':
      return t('cloudBots.merge.headChanged', '{{pr}} changed after the merge was asked for', {
        pr
      })
    case 'disarming':
      return t('cloudBots.merge.disarming', 'Cancelling the merge of {{pr}}', { pr })
    case 'disarmed':
      return intent.disarmedBy === 'github_user'
        ? t('cloudBots.merge.cancelledGithub', '{{pr}}: merge cancelled on GitHub', { pr })
        : t('cloudBots.merge.cancelled', '{{pr}}: merge cancelled', { pr })
    case 'expired':
      return t('cloudBots.merge.expired', '{{pr}} is open; the merge request expired', { pr })
    case 'uncertain':
      return t('cloudBots.merge.uncertain', '{{pr}}: merge state unknown', { pr })
    case 'unknown':
      return null
  }
}

export function cloudBotMergeBlockerCopy(
  blocker: MergeIntentView['blockers'][number],
  t: Translate
): string {
  switch (blocker.kind) {
    case 'check':
      return t('cloudBots.mergeBlocker.check', 'check “{{name}}”', { name: blocker.name })
    case 'review':
      return t('cloudBots.mergeBlocker.review', 'a review is required')
    case 'conflict':
      return t('cloudBots.mergeBlocker.conflict', 'merge conflict')
    case 'queue':
      return t('cloudBots.mergeBlocker.queue', 'waiting in the merge queue')
    case 'protection':
      return t('cloudBots.mergeBlocker.protection', 'branch protection')
    case 'unknown':
      return blocker.name
  }
}

/** A merge intent the broker still holds: it can be cancelled. */
export function isActiveMergeIntent(intent: MergeIntentView | undefined): boolean {
  return (
    intent?.state === 'pending' ||
    intent?.state === 'submitting' ||
    intent?.state === 'queued' ||
    intent?.state === 'blocked'
  )
}

/** Needs-you groups: questions unblock work, reviews decide publication, the rest need a fix. */
export type CloudBotNeedsYouGroup = 'questions' | 'reviews' | 'fixes'

export function cloudBotNeedsYouGroup(kind: NeedsYouItem['kind']): CloudBotNeedsYouGroup {
  // Every other kind (logins, merges, uncertain or closed PRs, new ones) needs a fix.
  return kind === 'question' ? 'questions' : kind === 'review' ? 'reviews' : 'fixes'
}

/**
 * A blocked run's blockers, shown under "Blocked" in the run view, and the rest of its Needs-you
 * items for the list below, so none shows twice. The blockers are this run's `blocker` Needs-you
 * items, which the server sends only to readers who may see them (RunDetail carries no prompts,
 * DESIGN 6.4); a reader with none, or a run not waiting on a blocker, keeps every item in the list.
 */
export function splitRunBlockers(
  run: Pick<RunDetail, 'runId' | 'phase' | 'waitReason'>,
  items: readonly NeedsYouItem[]
): { blockers: NeedsYouItem[]; rest: NeedsYouItem[] } {
  const mine = items.filter((item) => item.runId === run.runId)
  if (run.waitReason !== 'blocker' || isTerminalPhase(run.phase)) {
    return { blockers: [], rest: mine }
  }
  return {
    blockers: mine.filter((item) => item.kind === 'blocker'),
    rest: mine.filter((item) => item.kind !== 'blocker')
  }
}

/** A blocker's server text, as is, whatever its code: the approval's prompt, else the item's title. */
export function blockerText(item: NeedsYouItem): string {
  return item.approval?.prompt || item.title
}
