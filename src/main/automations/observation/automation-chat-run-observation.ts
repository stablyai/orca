import type { AgentJournalSnapshot } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionSendResult } from '../../../shared/agent-session/agent-session-wire'
import { journalRowReplyText } from '../../../shared/agent-session/view/messages/antigravity-invented-user-turn'
import { agentJournalSubmissionKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import {
  readAgentJournalTurn,
  readAgentJournalTurnOutcome
} from '../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import { createAutomationOutputSnapshotBuffer } from '../launch/automation-launch'
import type { AutomationRunCompletionObservation } from './run-completion-watcher'
import type { AutomationRunInputRequest } from '../../../shared/automations/history/automation-run'

const INPUT_REQUEST_DETAIL_LIMIT = 200
import {
  automationRunFailure,
  type AutomationRunFailure
} from '../../../shared/automations/history/automation-run-failure-copy'

export function resolveChatAutomationRun(
  snapshot: AgentJournalSnapshot,
  messageId: string,
  agent: string,
  queued: AgentSessionSendResult | null = null
) {
  const submission =
    queued && 'submission' in queued
      ? queued.submission
      : snapshot.submissions.find((entry) => entry.clientMessageId === messageId)
  const turnItem = submission ? submissionTurn(snapshot, submission) : undefined
  const observation = observationForResolvedRun(snapshot, submission, turnItem, agent, queued)
  return {
    submission,
    turnItem,
    observation,
    inputRequest: observation || !turnItem ? null : chatRunInputRequest(snapshot, turnItem.itemId)
  }
}

/** The run's turn is blocked on a question or approval nobody has answered yet. */
export function chatRunInputRequest(
  snapshot: AgentJournalSnapshot,
  turnItemId: string
): Omit<AutomationRunInputRequest, 'since'> | null {
  for (const item of snapshot.items) {
    const { body } = item
    if (
      (body.kind !== 'question' && body.kind !== 'approval') ||
      body.resolution.state !== 'pending' ||
      (item.turnScope?.kind === 'turn' && item.turnScope.turnItemId !== turnItemId)
    ) {
      continue
    }
    const detail =
      body.kind === 'question'
        ? (body.questions?.[0]?.question ?? body.question)
        : (body.displayName ?? body.title)
    return {
      kind: body.kind,
      detail: detail.trim() ? detail.trim().slice(0, INPUT_REQUEST_DETAIL_LIMIT) : null
    }
  }
  return null
}

export function chatAutomationRunObservation(
  snapshot: AgentJournalSnapshot,
  messageId: string,
  agent: string,
  queued: AgentSessionSendResult | null = null
): AutomationRunCompletionObservation | null {
  return resolveChatAutomationRun(snapshot, messageId, agent, queued).observation
}

function observationForResolvedRun(
  snapshot: AgentJournalSnapshot,
  submission: AgentJournalSnapshot['submissions'][number] | undefined,
  turnItem: AgentJournalSnapshot['items'][number] | undefined,
  agent: string,
  queued: AgentSessionSendResult | null = null
): AutomationRunCompletionObservation | null {
  if (queued && 'queued' in queued) {
    return queued.queued.state === 'withdrawn' || queued.queued.state === 'returned'
      ? {
          status: 'dispatch_failed',
          ...automationRunFailure('agentDidNotReceiveQueuedPrompt', { agent })
        }
      : null
  }
  if (!submission) {
    return null
  }
  const turn = turnItem ? readAgentJournalTurn(turnItem.body) : null
  if (!turn || !turnItem) {
    if (
      submission.dispatchState === 'rejected' &&
      automationAgentDidNotStart(submission.rejection)
    ) {
      return { status: 'dispatch_failed', ...automationAgentDidNotStartFailure(agent) }
    }
    return submission.dispatchState === 'rejected' || submission.dispatchState === 'unknown'
      ? {
          status: 'dispatch_failed',
          ...automationRunFailure('agentCouldNotConfirmPromptOpenChatRunningItAgain', { agent })
        }
      : null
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

/** A run sent before Topo could find its turn again: its chat has finished, but which reply was the run's is unknown. */
export function automationRunResultNotRecorded(agent: string): AutomationRunFailure {
  return automationRunFailure('agentResultNotRecorded', { agent })
}
