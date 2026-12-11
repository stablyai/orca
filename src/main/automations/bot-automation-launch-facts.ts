import { randomUUID } from 'node:crypto'
import type { Automation } from '../../shared/automations/automation-definition'
import type {
  AutomationPullRequestChat,
  AutomationRun
} from '../../shared/automations/history/automation-run'
import { normalizePrWatchSubject } from '../bots/bot-pr-watch-triggers'
import type { AutomationBotRunTarget } from './bot-run-target'
import { AutomationRunLaunchError } from './launch/automation-launch'

export type ReadCreatedConversation = (sessionId: string) =>
  | {
      sessionId: string
      location: { workspaceId: string; executionHostId: string; workspaceKind: string }
    }
  | null
  | undefined

/** A live PR event, not Run now's replay or a different event folded into the pending run. */
function launchingPullRequest(automation: Automation, run: AutomationRun): string | null {
  const event = run.event
  if (
    run.trigger !== 'event' ||
    event?.source !== 'github' ||
    !event.subject ||
    run.triggeredBy?.source !== 'github' ||
    run.triggeredBy.event !== event.event ||
    !['pr_opened', 'review_requested', 'ci_finished', 'ci_passed', 'ci_failed'].includes(
      event.event
    )
  ) {
    return null
  }
  const rule = automation.on?.find((entry) => entry.id === event.triggerId)
  if (rule?.source !== 'github' || rule.event !== event.event) {
    return null
  }
  const pr = normalizePrWatchSubject(event.subject)
  if (!pr) {
    return null
  }
  const repo = pr.slice(0, pr.lastIndexOf('#'))
  // A delivery already in transit may predate a rule edit. Ref-resolved scopes retain their labels.
  if (
    rule.in?.length &&
    !rule.in.some((scope) => (rule.names?.[scope] ?? scope).trim().toLowerCase() === repo)
  ) {
    return null
  }
  return !rule.subject || normalizePrWatchSubject(rule.names?.[rule.subject] ?? rule.subject) === pr
    ? pr
    : null
}

export function reservePullRequestChat(
  automation: Automation,
  run: AutomationRun,
  target: AutomationBotRunTarget
): AutomationPullRequestChat | undefined {
  // Only startConversation owns a fresh chat; a thread answer, Home, or existing chat does not.
  if (
    target.runsIn !== 'new' ||
    automation.bot?.botId !== target.bot.id ||
    automation.bot.resultsTo === 'thread' ||
    run.event?.conversation
  ) {
    return undefined
  }
  const pullRequest = launchingPullRequest(automation, run)
  return pullRequest ? { pullRequest, botId: target.bot.id, sessionId: randomUUID() } : undefined
}

export function failedPullRequestChat(
  error: unknown,
  pullRequestChat: AutomationPullRequestChat | undefined,
  target: AutomationBotRunTarget,
  read: ReadCreatedConversation | undefined
): unknown {
  if (!pullRequestChat || !read) {
    return error
  }
  try {
    const record = read(pullRequestChat.sessionId)
    if (
      record?.sessionId !== pullRequestChat.sessionId ||
      record.location.workspaceId !== target.workspaceId ||
      record.location.executionHostId !== target.bot.hostId ||
      record.location.workspaceKind !== 'folder'
    ) {
      return error
    }
  } catch {
    // A failed lookup proves nothing and must not replace the original launch error.
    return error
  }
  return new AutomationRunLaunchError(
    error instanceof Error ? error.message : String(error),
    {
      sessionKind: 'chat',
      workspaceId: target.workspaceId,
      workspaceDisplayName: target.bot.name,
      terminalSessionId: null,
      chatSessionId: pullRequestChat.sessionId,
      pullRequestChat
    },
    { cause: error }
  )
}

// Shown word for word; bounded like the chat's other recorded errors.
const MAX_NOT_STARTED_ERROR_LENGTH = 2000

export function notStartedError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  return message.slice(0, MAX_NOT_STARTED_ERROR_LENGTH)
}
