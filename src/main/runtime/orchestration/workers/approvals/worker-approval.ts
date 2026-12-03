/** A worker's permission prompt as its coordinator sees it: which option an answer picks, and the
 *  structured payload its escalation and closing message carry. */
import type {
  AgentJournalApprovalItem,
  AgentJournalPromptOption
} from '../../../../../shared/agent-session/journal/agent-session-journal-types'

import {
  closedApproval,
  type WorkerApprovalAnswerer,
  type WorkerApprovalDecision,
  type WorkerApprovalOutcome,
  type WorkerApprovalPayload
} from '../../../../../shared/orchestration/approvals/worker-approval-payload'
import { replaceDispatchCapabilities } from '../../terminal-authority/views/worker-terminal-redaction'

/** Masks dispatch capability tokens in an approval summary before it leaves the worker. */
export function redactWorkerApprovalSummary(
  summary: WorkerApprovalPayload['summary']
): WorkerApprovalPayload['summary'] {
  return {
    title: replaceDispatchCapabilities(summary.title).value,
    ...(summary.tool !== undefined
      ? { tool: replaceDispatchCapabilities(summary.tool).value }
      : {}),
    detail: summary.detail === null ? null : replaceDispatchCapabilities(summary.detail).value,
    reason: summary.reason === null ? null : replaceDispatchCapabilities(summary.reason).value
  }
}

export function redactWorkerApprovalPayload(
  approval: WorkerApprovalPayload
): WorkerApprovalPayload {
  return {
    ...approval,
    summary: redactWorkerApprovalSummary(approval.summary),
    ...(approval.outcome
      ? {
          outcome: {
            ...approval.outcome,
            reason:
              approval.outcome.reason === null
                ? null
                : replaceDispatchCapabilities(approval.outcome.reason).value
          }
        }
      : {})
  }
}

export function antigravityApprovalPayload(
  hold: {
    approvalId: string
    handle: string
    dispatch: { id: string; task_id: string }
    prompt: {
      title: string
      tool?: string
      detail: string | null
      reason: string | null
      allow: unknown
      deny: unknown
    }
  },
  outcome?: WorkerApprovalOutcome
): WorkerApprovalPayload {
  const { prompt, handle, dispatch } = hold
  const open: WorkerApprovalPayload = {
    v: 1,
    approvalId: hold.approvalId,
    state: 'open',
    worker: { handle, dispatchId: dispatch.id, taskId: dispatch.task_id },
    summary: {
      title: prompt.title,
      ...(prompt.tool ? { tool: prompt.tool } : {}),
      detail: prompt.detail,
      reason: prompt.reason
    },
    allowedActions: (['allow', 'deny'] as const).filter((action) => Boolean(prompt[action]))
  }
  return redactWorkerApprovalPayload(outcome ? closedApproval(open, outcome) : open)
}

/** The outcome of a chat prompt Orca answered: its reason is told only when it went to the worker
 *  as mail. */
export function chatAnswerOutcome(input: {
  by: WorkerApprovalAnswerer
  decision: WorkerApprovalDecision
  reason: string | null
  reasonMailed: boolean
}): WorkerApprovalOutcome {
  return {
    by: input.by,
    decision: input.decision,
    reason: input.reasonMailed ? input.reason : null,
    reasonDelivered: false
  }
}

const INTENT_OF: Record<WorkerApprovalDecision, AgentJournalPromptOption['intent']> = {
  allow: 'allow_once',
  deny: 'reject_once'
}

// Bounds the escalation, not the prompt: the full text stays in the worker's chat.
const SUMMARY_DETAIL_MAX_CHARS = 2_000

/** The one option a decision may pick: allow once or reject once. Never a standing rule, a stop,
 *  or a guess by position; none, or more than one, means Orca cannot answer it. */
export function workerApprovalOption(
  options: readonly AgentJournalPromptOption[],
  decision: WorkerApprovalDecision
): AgentJournalPromptOption | null {
  const matching = options.filter((option) => option.intent === INTENT_OF[decision])
  return matching.length === 1 ? matching[0] : null
}

export function workerApprovalActions(
  options: readonly AgentJournalPromptOption[]
): WorkerApprovalDecision[] {
  return (['allow', 'deny'] as const).filter((decision) =>
    Boolean(workerApprovalOption(options, decision))
  )
}

/** What the picked option meant, read back from a settled prompt. */
export function workerApprovalDecisionOf(
  item: AgentJournalApprovalItem
): WorkerApprovalDecision | null {
  const selected = item.options.find((option) => option.id === item.resolution.selectedOptionId)
  return selected?.intent === 'allow_once' || selected?.intent === 'allow_always'
    ? 'allow'
    : selected?.intent === 'reject_once' || selected?.intent === 'reject_always'
      ? 'deny'
      : null
}

export function workerApprovalPayload(input: {
  approvalId: string
  item: AgentJournalApprovalItem
  worker: WorkerApprovalPayload['worker']
  outcome?: WorkerApprovalOutcome
}): WorkerApprovalPayload {
  const { item, outcome } = input
  const redactedDetail =
    item.detail === null ? null : replaceDispatchCapabilities(item.detail).value
  const detail =
    redactedDetail && redactedDetail.length > SUMMARY_DETAIL_MAX_CHARS
      ? `${redactedDetail.slice(0, SUMMARY_DETAIL_MAX_CHARS)}…`
      : redactedDetail
  const open: WorkerApprovalPayload = {
    v: 1,
    approvalId: input.approvalId,
    state: 'open',
    worker: input.worker,
    summary: redactWorkerApprovalSummary({
      title: item.displayName ? `Allow ${item.displayName}?` : item.title,
      ...(item.toolName ? { tool: item.toolName } : {}),
      detail,
      reason: item.decisionReason ?? null
    }),
    allowedActions: workerApprovalActions(item.options),
    ...(item.personOnly ? { personOnly: true } : {})
  }
  return outcome ? redactWorkerApprovalPayload(closedApproval(open, outcome)) : open
}
