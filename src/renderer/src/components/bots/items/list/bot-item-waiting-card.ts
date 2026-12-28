// Derived hover-card copy for Waiting rows with an active linked wait/automation.
import type { Translate } from '@/i18n/use-translate'
import type { AutomationLabelTrigger } from '../../../../../../shared/automations/automation-wait-label'
import type { BotItem, BotItemLinkView } from '../../../../../../shared/bots/items/bot-items'

export type BotItemAutomationLink = Extract<BotItemLinkView, { kind: 'automation' }>

export type BotItemWaitingCard = {
  heading: string
  note: string | null
}

/** Whether a non-snoozed row needs a second line, without formatting every off-screen wait. */
export function hasBotItemWaitSummary(item: BotItem): boolean {
  return (
    item.status === 'waiting' &&
    (Boolean(item.wait?.text.trim()) ||
      item.links.some((link) => link.kind === 'automation' && link.active))
  )
}

/** The active linked automation driving a Waiting row's hover card: soonest future wake first. */
export function botItemWaitingAutomation(
  item: Pick<BotItem, 'status' | 'links'>,
  now: number
): BotItemAutomationLink | null {
  if (item.status !== 'waiting') {
    return null
  }
  let best: BotItemAutomationLink | null = null
  let bestAt = Number.POSITIVE_INFINITY
  for (const link of item.links) {
    if (link.kind !== 'automation' || !link.active) {
      continue
    }
    const wakesAt = link.wakesAt
    const linkAt = wakesAt !== undefined && wakesAt > now ? wakesAt : Number.POSITIVE_INFINITY
    if (!best || linkAt < bestAt) {
      best = link
      bestAt = linkAt
    }
  }
  return best
}

function githubTriggerSubject(event: string, t: Translate): string {
  switch (event) {
    case 'ci_passed':
    case 'ci_failed':
    case 'ci_finished':
      return t('bots.items.row.waitingOn.ciChecks', 'CI checks')
    case 'workflow_finished':
      return t('bots.items.row.waitingOn.githubActionsBuild', 'GitHub Actions build')
    case 'deploy_finished':
      return t('bots.items.row.waitingOn.deploy', 'deploy')
    case 'pr_merged':
      return t('bots.items.row.waitingOn.prMerge', 'PR merge')
    case 'pr_closed':
      return t('bots.items.row.waitingOn.prClose', 'PR close')
    case 'review':
    case 'review_comment':
    case 'review_requested':
      return t('bots.items.row.waitingOn.prReview', 'PR review')
    case 'comment':
    case 'mentioned':
      return t('bots.items.row.waitingOn.githubReply', 'GitHub reply')
    case 'pr_opened':
    case 'pr_pushed':
    case 'pr_conflicted':
    case 'pr_ready':
      return t('bots.items.row.waitingOn.prUpdate', 'PR update')
    case 'issue_opened':
    case 'issue_closed':
    case 'assigned':
    case 'labeled':
      return t('bots.items.row.waitingOn.githubIssue', 'GitHub issue')
    case 'security_alert':
      return t('bots.items.row.waitingOn.securityAlert', 'security alert')
    default:
      return t('bots.items.row.waitingOn.githubEvent', 'GitHub event')
  }
}

export function waitingTriggerSubject(trigger: AutomationLabelTrigger, t: Translate): string {
  switch (trigger.source) {
    case 'github':
      return githubTriggerSubject(trigger.event, t)
    case 'slack':
      return trigger.event === 'reaction'
        ? t('bots.items.row.waitingOn.slackReaction', 'Slack reaction')
        : t('bots.items.row.waitingOn.slackReply', 'Slack reply')
    case 'linear':
      return t('bots.items.row.waitingOn.linearIssue', 'Linear issue')
    case 'gmail':
      return t('bots.items.row.waitingOn.email', 'email')
    case 'calendar':
      return t('bots.items.row.waitingOn.calendarEvent', 'calendar event')
    case 'webhook':
      return t('bots.items.row.waitingOn.webhook', 'webhook')
    default:
      return t('bots.items.row.waitingOn.event', 'event')
  }
}

function normalizeForDuplicateCheck(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
}

export function botItemWaitingCard(
  item: Pick<BotItem, 'status' | 'links' | 'wait'>,
  now: number,
  t: Translate,
  formatTime: (at: number, now: number) => string
): BotItemWaitingCard | null {
  const link = botItemWaitingAutomation(item, now)
  if (!link) {
    return null
  }
  const firstTrigger = link.on?.[0]
  const what = firstTrigger
    ? waitingTriggerSubject(firstTrigger, t)
    : link.on === undefined && link.wakesAt === undefined
      ? link.name?.trim() || t('bots.items.row.waitingOn.automation', 'automation')
      : null
  const base = what
    ? t('bots.items.row.waitingOnEvent', 'Waiting on {{what}}', { what })
    : t('bots.items.row.waitingOnReminder', 'Waiting on reminder')
  const heading =
    link.wakesAt !== undefined && link.wakesAt > now
      ? what
        ? t('bots.items.row.waitingOnUntil', 'Waiting on {{what}} · until {{when}}', {
            what,
            when: formatTime(link.wakesAt, now)
          })
        : t('bots.items.row.waitingOnReminderAt', 'Waiting on reminder · {{when}}', {
            when: formatTime(link.wakesAt, now)
          })
      : base

  const rawNote = item.wait?.text.trim() ?? ''
  if (!rawNote) {
    return { heading, note: null }
  }
  const normalizedNote = normalizeForDuplicateCheck(rawNote)
  const isDuplicate =
    normalizedNote === normalizeForDuplicateCheck(heading) ||
    normalizedNote === normalizeForDuplicateCheck(base)
  return { heading, note: isDuplicate ? null : rawNote }
}
