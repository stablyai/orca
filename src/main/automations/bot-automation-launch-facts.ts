import { errorMessage } from '../../shared/errors/error-message'
import { sliceAtCodeUnitLimit } from '../../shared/text/surrogate-safe-text-slice'
import { randomUUID } from 'node:crypto'
import type { AutomationConnectorEventTrigger } from '../../shared/automation-event-triggers'
import type { Automation } from '../../shared/automations/automation-definition'
import type {
  AutomationGitHubPullRequestIdentity,
  AutomationPullRequestChat,
  AutomationRun
} from '../../shared/automations/history/automation-run'
import { normalizePrWatchSubject } from '../bots/bot-pr-watch-triggers'
import type { AutomationBotRunTarget } from './bot-run-target'
import { AutomationRunLaunchError, type AutomationLaunch } from './launch/automation-launch'
import type { AutomationLaunchGate } from './launch/automation-launch-gate'
import { takeOpenedPullRequest } from './automation-opened-pr-provenance'

export type ReadCreatedConversation = (sessionId: string) =>
  | {
      sessionId: string
      location: { workspaceId: string; executionHostId: string; workspaceKind: string }
    }
  | null
  | undefined

/** A live PR event, not Run now's replay or a different event folded into the pending run. */
function launchingPullRequest(automation: Automation, run: AutomationRun) {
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
    ? { pullRequest: pr, rule }
    : null
}

// GitHub app installations can change. A resolved rule must still agree on repository and,
// for a subject, PR number, even if its display label matches a stale delivery.
function stablePullRequestIdentity(
  identity: AutomationGitHubPullRequestIdentity | undefined,
  pullRequest: string,
  rule: Extract<AutomationConnectorEventTrigger, { source: 'github' }>
) {
  if (!identity || rule.event !== 'pr_opened') {
    return undefined
  }
  const split = pullRequest.lastIndexOf('#')
  const repo = pullRequest.slice(0, split)
  const number = pullRequest.slice(split + 1)
  if (number !== String(identity.pullRequestNumber)) {
    return undefined
  }
  const matchesRef = (scope: string, subject: boolean) => {
    const ref = /^github:[1-9]\d{0,19}:([1-9]\d{0,19})(?::([1-9]\d{0,19}))?$/.exec(scope)
    if (!ref) {
      return subject
        ? normalizePrWatchSubject(scope) === pullRequest
        : scope.trim().toLowerCase() === repo
    }
    return ref[1] === identity.repositoryId && ref[2] === (subject ? number : undefined)
  }
  if (
    (rule.subject && !matchesRef(rule.subject, true)) ||
    (rule.in?.length &&
      !rule.in.some(
        (scope) =>
          (rule.names?.[scope] ?? scope).trim().toLowerCase() === repo && matchesRef(scope, false)
      ))
  ) {
    return undefined
  }
  return identity
}

export function reservePullRequestChat(
  automation: Automation,
  run: AutomationRun,
  target: AutomationBotRunTarget,
  observation?: {
    gate: AutomationLaunchGate
    sessions: { readCreatedConversation?: ReadCreatedConversation }
  }
): AutomationPullRequestChat | undefined {
  // The connector attestation is one launch's only, never a persisted retry or replay.
  const identity = takeOpenedPullRequest(run.event)
  // Only startConversation owns a fresh chat; a thread answer, Home, or existing chat does not.
  if (
    target.runsIn !== 'new' ||
    automation.bot?.botId !== target.bot.id ||
    automation.bot.resultsTo === 'thread' ||
    run.event?.conversation
  ) {
    return undefined
  }
  const launch = launchingPullRequest(automation, run)
  if (!launch) {
    return undefined
  }
  const { pullRequest, rule } = launch
  const github = run.eventKeys?.length
    ? undefined
    : stablePullRequestIdentity(identity, pullRequest, rule)
  const receipt = {
    pullRequest,
    ...(github ? { github } : {}),
    botId: target.bot.id,
    sessionId: randomUUID()
  }
  if (observation?.sessions.readCreatedConversation) {
    const read = observation.sessions.readCreatedConversation
    observation.gate.recordPartialStart?.(() => readPersistedPullRequestChat(receipt, target, read))
  }
  return receipt
}

export function readPersistedPullRequestChat(
  pullRequestChat: AutomationPullRequestChat | undefined,
  target: AutomationBotRunTarget,
  read: ReadCreatedConversation | undefined
): AutomationLaunch | undefined {
  if (!pullRequestChat || !read) {
    return undefined
  }
  try {
    const record = read(pullRequestChat.sessionId)
    if (
      record?.sessionId !== pullRequestChat.sessionId ||
      record.location.workspaceId !== target.workspaceId ||
      record.location.executionHostId !== target.bot.hostId ||
      record.location.workspaceKind !== 'folder'
    ) {
      return undefined
    }
  } catch {
    // A failed lookup proves nothing and must not replace the original launch error.
    return undefined
  }
  return {
    sessionKind: 'chat',
    workspaceId: target.workspaceId,
    workspaceDisplayName: target.bot.name,
    terminalSessionId: null,
    chatSessionId: pullRequestChat.sessionId,
    pullRequestChat
  }
}

export function failedPullRequestChat(
  error: unknown,
  pullRequestChat: AutomationPullRequestChat | undefined,
  target: AutomationBotRunTarget,
  read: ReadCreatedConversation | undefined
): unknown {
  const persisted = readPersistedPullRequestChat(pullRequestChat, target, read)
  return persisted
    ? new AutomationRunLaunchError(
        error instanceof Error ? error.message : String(error),
        persisted,
        {
          cause: error
        }
      )
    : error
}

// Shown word for word; bounded like the chat's other recorded errors.
const MAX_NOT_STARTED_ERROR_LENGTH = 2000

export function notStartedError(error: unknown): string {
  return sliceAtCodeUnitLimit(errorMessage(error), MAX_NOT_STARTED_ERROR_LENGTH)
}
