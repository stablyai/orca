import type { AgentJournalSnapshot } from '#shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionSendResult } from '#shared/agent-session/agent-session-wire'
import { journalRowReplyText } from '#shared/agent-session/view/messages/antigravity-invented-user-turn'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import {
  readAgentJournalTurn,
  readAgentJournalTurnOutcome
} from '#shared/agent-session/lifecycle/records/agent-session-turn-record'
import { createAutomationOutputSnapshotBuffer } from '../launch/automation-launch'
import type { AutomationRunCompletionObservation } from './run-completion-watcher'
import { readAgentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import {
  automationRunFailure,
  automationRunProviderDetail,
  type AutomationRunFailure
} from '#shared/automations/history/automation-run-failure-copy'
import { automationRunAgentAuthErrorText } from '#shared/automations/history/automation-run-auth-failure'
import {
  structuredAgentSessionFailureDetail,
  structuredAgentSessionTurnFailure,
  structuredAgentSessionTurnFailureDetail,
  structuredAgentSessionTurnFailureEvidence
} from '#shared/agent-session/requests/structured-agent-session-turn-failure'

function chatRunAuthFailure(agent: string, raw: unknown): AutomationRunFailure | null {
  const fact = readAgentSessionFailureFact(raw)
  if (fact?.kind !== 'notSignedIn') {
    return null
  }
  const errorParams: Record<string, string> = fact.account
    ? { agent, account: fact.account }
    : { agent }
  const error = automationRunAgentAuthErrorText(errorParams)
  return error ? { error, errorCode: 'agentAuthFailed', errorParams } : null
}

export function resolveChatAutomationRun(
  snapshot: AgentJournalSnapshot,
  messageId: string,
  agent: string,
  queued: AgentSessionSendResult | null = null,
  returnedRejection?: unknown
) {
  const submission =
    queued && 'submission' in queued
      ? queued.submission
      : snapshot.submissions.find((entry) => entry.clientMessageId === messageId)
  const turnItem = submission ? submissionTurn(snapshot, submission) : undefined
  const observation =
    queued && 'queued' in queued
      ? queued.queued.state === 'withdrawn' || queued.queued.state === 'returned'
        ? {
            status: 'dispatch_failed' as const,
            ...((queued.queued.state === 'returned'
              ? chatRunAuthFailure(agent, returnedRejection)
              : null) ?? automationRunFailure('agentDidNotReceiveQueuedPrompt', { agent }))
          }
        : null
      : observationForResolvedRun(snapshot, submission, turnItem, agent)
  return { submission, turnItem, observation }
}

function observationForResolvedRun(
  snapshot: AgentJournalSnapshot,
  submission: AgentJournalSnapshot['submissions'][number] | undefined,
  turnItem: AgentJournalSnapshot['items'][number] | undefined,
  agent: string
): AutomationRunCompletionObservation | null {
  if (!submission) {
    return null
  }
  const turn = turnItem ? readAgentJournalTurn(turnItem.body) : null
  if (!turn || !turnItem) {
    if (submission.dispatchState === 'rejected') {
      const auth = chatRunAuthFailure(agent, submission.rejection)
      if (auth) {
        return { status: 'dispatch_failed', ...auth }
      }
      if (automationAgentDidNotStart(submission.rejection)) {
        return { status: 'dispatch_failed', ...automationAgentDidNotStartFailure(agent) }
      }
    }
    if (submission.dispatchState !== 'rejected' && submission.dispatchState !== 'unknown') {
      return null
    }
    const failure = automationRunFailure('agentCouldNotConfirmPromptOpenChatRunningItAgain', {
      agent
    })
    return {
      status: 'dispatch_failed',
      ...failure,
      ...automationRunProviderDetail(structuredAgentSessionFailureDetail(submission.rejection), [
        failure.error
      ])
    }
  }
  if (turn.state === 'running') {
    return null
  }
  const buffer = createAutomationOutputSnapshotBuffer()
  for (const item of snapshot.items) {
    if (
      item.agentId ||
      item.turnScope?.kind !== 'turn' ||
      item.turnScope.turnItemId !== turnItem.itemId ||
      item.body.kind !== 'message' ||
      item.body.role !== 'assistant'
    ) {
      continue
    }
    for (const block of item.body.blocks) {
      if (block.type === 'text') {
        buffer.append(`${journalRowReplyText(item.itemId, 'assistant', block.text)}\n`)
      }
    }
  }
  const outcome = readAgentJournalTurnOutcome(turn)
  return {
    status: outcome === 'success' ? 'completed' : 'dispatch_failed',
    outputSnapshot: buffer.snapshot(),
    ...(outcome === 'success'
      ? { error: null }
      : automationRunFailure(
          outcome === 'cancellation' || turn.state === 'interrupted'
            ? 'agentInterruptedOpenChat'
            : 'agentDidNotComplete',
          { agent }
        ))
  }
}

/** A failed turn's provider words added for the run's Details. The run's snapshot holds only
 *  assistant messages, so its status rows are read once, and only for a failed turn. */
export async function withProviderDetail(
  observation: AutomationRunCompletionObservation,
  turnItem: AgentJournalSnapshot['items'][number] | undefined,
  host: {
    journalReads(sessionId: string): Promise<{
      requestFailure(kind: 'turn', id: string): Promise<AgentJournalSnapshot>
    }>
  },
  sessionId: string,
  agent = 'Agent'
): Promise<AutomationRunCompletionObservation> {
  const turn = turnItem ? readAgentJournalTurn(turnItem.body) : null
  if (
    observation.status !== 'dispatch_failed' ||
    !turnItem ||
    turnItem.agentId ||
    !turn ||
    turn.state === 'interrupted' ||
    readAgentJournalTurnOutcome(turn) !== 'failure'
  ) {
    return observation
  }
  try {
    const { items } = await (
      await host.journalReads(sessionId)
    ).requestFailure('turn', turnItem.itemId)
    const auth =
      structuredAgentSessionTurnFailureEvidence(items, turnItem.itemId)?.failureCause ===
      'notSignedIn'
        ? chatRunAuthFailure(agent, structuredAgentSessionTurnFailure(items, turnItem.itemId))
        : null
    if (auth) {
      return { ...observation, ...auth }
    }
    return {
      ...observation,
      ...automationRunProviderDetail(
        structuredAgentSessionTurnFailureDetail(items, turnItem.itemId),
        [observation.error, observation.outputSnapshot?.content]
      )
    }
  } catch {
    return observation
  }
}

function submissionTurn(
  snapshot: AgentJournalSnapshot,
  submission: AgentJournalSnapshot['submissions'][number]
) {
  const keys = new Set([
    agentJournalSubmissionKey(submission.clientMessageId),
    ...(submission.providerItemId ? [submission.providerItemId] : [])
  ])
  return snapshot.items.find((item) => {
    const turn = readAgentJournalTurn(item.body)
    return (
      turn &&
      !item.agentId &&
      (keys.has(turn.userItemId ?? '') ||
        (submission.answeredInTurn?.via === 'start' &&
          submission.answeredInTurn.turnItemId === item.itemId))
    )
  })
}

/** Rejections that mean the agent never finished starting, so it never saw the prompt: the start
 *  passed its limit or was stopped while starting (`hostStopped`), or the agent exited or failed
 *  while starting. */
const DID_NOT_START_KINDS: ReadonlySet<string> = new Set([
  'hostStopped',
  'providerStartFailed',
  'startFailed'
])

export function automationAgentDidNotStart(rejection: { kind: string } | undefined): boolean {
  return rejection !== undefined && DID_NOT_START_KINDS.has(rejection.kind)
}

export function automationAgentDidNotStartFailure(agent: string): AutomationRunFailure {
  return automationRunFailure('agentDidNotStartSlept', { agent })
}

/** A run sent before Orca could find its turn again: its chat has finished, but which reply was the run's is unknown. */
export function automationRunResultNotRecorded(agent: string): AutomationRunFailure {
  return automationRunFailure('agentResultNotRecorded', { agent })
}
