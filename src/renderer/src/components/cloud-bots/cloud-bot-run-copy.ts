// Words for the states the server computes (DESIGN 3). The client never derives a phase; it names
// the one it was sent, and an unknown value reads neutrally.
import type { Translate } from '@/i18n/use-translate'
import type {
  PublicationView,
  RunSummary,
  TaskView
} from '../../../../shared/cloud-bots/cloud-bots-run-wire'
import type { NeedsYouItem } from '../../../../shared/cloud-bots/cloud-bots-conversation-wire'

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
    default:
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
  const merge = publication.merge
  if (merge?.state) {
    switch (merge.state) {
      case 'merge_armed':
        return t('cloudBots.merge.armed', '{{pr}} merges when checks pass', { pr })
      case 'merged':
        return t('cloudBots.merge.merged', '{{pr}} merged', { pr })
      case 'merge_blocked':
        return t('cloudBots.merge.blocked', '{{pr}} can’t merge: {{reason}}', {
          pr,
          reason: cloudBotMergeBlockedCopy(merge.blockedReason, t)
        })
      case 'merge_disarmed':
        return merge.disarmedBy === 'github_user'
          ? t('cloudBots.merge.disarmedGithub', '{{pr}}: auto-merge turned off on GitHub', { pr })
          : t('cloudBots.merge.disarmed', '{{pr}}: auto-merge turned off', { pr })
      case 'merge_unavailable':
        return t(
          'cloudBots.merge.unavailable',
          '{{pr}} is open; the repo doesn’t allow auto-merge',
          {
            pr
          }
        )
      case 'merge_uncertain':
        return t('cloudBots.merge.uncertain', '{{pr}}: merge state unknown', { pr })
      case 'unknown':
        break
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

export function cloudBotMergeBlockedCopy(reason: string | null | undefined, t: Translate): string {
  switch (reason) {
    case 'checks_failed':
      return t('cloudBots.mergeBlocked.checks', 'checks failed')
    case 'conflict':
      return t('cloudBots.mergeBlocked.conflict', 'merge conflict')
    case 'review_required':
      return t('cloudBots.mergeBlocked.review', 'a review is required')
    case 'protection':
      return t('cloudBots.mergeBlocked.protection', 'branch protection')
    case 'head_moved':
      return t('cloudBots.mergeBlocked.headMoved', 'the branch moved')
    case 'protected_paths':
      return t('cloudBots.mergeBlocked.protectedPaths', 'it changes workflow or policy files')
    default:
      return t('cloudBots.mergeBlocked.other', 'GitHub refused')
  }
}

/** Needs-you groups: questions unblock work, reviews decide publication, the rest need a fix. */
export type CloudBotNeedsYouGroup = 'questions' | 'reviews' | 'fixes'

export function cloudBotNeedsYouGroup(kind: NeedsYouItem['kind']): CloudBotNeedsYouGroup {
  switch (kind) {
    case 'question':
      return 'questions'
    case 'review':
      return 'reviews'
    default:
      return 'fixes'
  }
}
