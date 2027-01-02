/** A worker's permission prompt as its coordinator sees it: which option an answer picks, and the
 *  structured payload its escalation and closing message carry. */
import type {
  AgentJournalApprovalItem,
  AgentJournalPromptOption
} from '#shared/agent-session/journal/agent-session-journal-types'

import {
  closedApproval,
  type WorkerApprovalAnswerDecision,
  type WorkerApprovalDecision,
  type WorkerApprovalOutcome,
  type WorkerApprovalPayload
} from '#shared/orchestration/approvals/worker-approval-payload'
import { ellipsizeCodeUnits } from '#shared/text/surrogate-safe-text-slice'
import { replaceWrappedDispatchCapabilities } from '../../terminal-authority/views/worker-terminal-redaction'

/** Masks dispatch capability tokens in an approval summary and reports whether any match crossed a line break. */
export function redactApprovalSummaryFields(summary: WorkerApprovalPayload['summary']): {
  summary: WorkerApprovalPayload['summary']
  wrapped: boolean
} {
  const title = replaceWrappedDispatchCapabilities(summary.title)
  const tool = summary.tool !== undefined ? replaceWrappedDispatchCapabilities(summary.tool) : null
  const detail = summary.detail === null ? null : replaceWrappedDispatchCapabilities(summary.detail)
  const reason = summary.reason === null ? null : replaceWrappedDispatchCapabilities(summary.reason)
  return {
    summary: {
      title: title.value,
      ...(summary.isCommand !== undefined ? { isCommand: summary.isCommand } : {}),
      ...(tool ? { tool: tool.value } : {}),
      detail: detail?.value ?? null,
      reason: reason?.value ?? null
    },
    wrapped:
      title.wrapped ||
      tool?.wrapped === true ||
      detail?.wrapped === true ||
      reason?.wrapped === true
  }
}

/** Masks dispatch capability tokens in an approval summary before it leaves the worker. */
export function redactWorkerApprovalSummary(
  summary: WorkerApprovalPayload['summary']
): WorkerApprovalPayload['summary'] {
  return redactApprovalSummaryFields(summary).summary
}

/** What the relayed card shows as detail: a prompt with no detail or reason may say what it asks only in its description. */
function relayedApprovalDetail(item: AgentJournalApprovalItem): string | null {
  return item.detail ?? (item.decisionReason ? null : (item.description ?? null))
}

/** True when capability masking on this chat prompt collapsed text across a line break. */
export function chatApprovalRedactedAcrossLines(item: AgentJournalApprovalItem): boolean {
  return redactApprovalSummaryFields({
    title: item.displayName ? `Allow ${item.displayName}?` : item.title,
    ...(item.toolName ? { tool: item.toolName } : {}),
    detail: relayedApprovalDetail(item),
    reason: item.decisionReason ?? null
  }).wrapped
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
                : replaceWrappedDispatchCapabilities(approval.outcome.reason).value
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

const INTENT_OF: Record<WorkerApprovalDecision, AgentJournalPromptOption['intent']> = {
  allow: 'allow_once',
  deny: 'reject_once'
}

// Bounds the escalation, not the prompt: the full text stays in the worker's chat.
const SUMMARY_DETAIL_MAX_CHARS = 2_000

/** The one option a decision may pick: allow once, allow for the session when the provider marks a
 *  session-scoped option, or reject once. Never a standing rule, a stop, or a guess by position;
 *  none, or more than one, means Orca cannot answer it. */
export function workerApprovalOption(
  options: readonly AgentJournalPromptOption[],
  decision: WorkerApprovalAnswerDecision
): AgentJournalPromptOption | null {
  const matching =
    decision === 'allowForSession'
      ? options.filter((option) => option.intent === 'allow_always' && option.sessionOnly === true)
      : options.filter((option) => option.intent === INTENT_OF[decision])
  return matching.length === 1 ? matching[0] : null
}

function workerApprovalActions(
  options: readonly AgentJournalPromptOption[]
): WorkerApprovalDecision[] {
  return (['allow', 'deny'] as const).filter((decision) =>
    Boolean(workerApprovalOption(options, decision))
  )
}

function workerApprovalAllowsForSession(options: readonly AgentJournalPromptOption[]): boolean {
  return Boolean(workerApprovalOption(options, 'allowForSession'))
}

/** What the picked option meant, read back from a settled prompt. */
export function workerApprovalDecisionOf(item: AgentJournalApprovalItem): {
  decision: WorkerApprovalDecision | null
  forSession?: true
} {
  const selected = item.options.find((option) => option.id === item.resolution.selectedOptionId)
  if (selected?.intent === 'allow_once') {
    return { decision: 'allow' }
  }
  if (selected?.intent === 'allow_always') {
    return { decision: 'allow', ...(selected.sessionOnly ? { forSession: true as const } : {}) }
  }
  if (selected?.intent === 'reject_once' || selected?.intent === 'reject_always') {
    return { decision: 'deny' }
  }
  return { decision: null }
}

export function workerApprovalPayload(input: {
  approvalId: string
  item: AgentJournalApprovalItem
  worker: WorkerApprovalPayload['worker']
  outcome?: WorkerApprovalOutcome
}): WorkerApprovalPayload {
  const { item, outcome } = input
  const rawDetail = relayedApprovalDetail(item)
  const detailMask = rawDetail === null ? null : replaceWrappedDispatchCapabilities(rawDetail)
  const detail = detailMask ? ellipsizeCodeUnits(detailMask.value, SUMMARY_DETAIL_MAX_CHARS) : null
  const rawTitle = item.displayName ? `Allow ${item.displayName}?` : item.title
  const titleMask = replaceWrappedDispatchCapabilities(rawTitle)
  const reasonMask =
    item.decisionReason !== undefined
      ? replaceWrappedDispatchCapabilities(item.decisionReason)
      : null
  const wrapped = detailMask?.wrapped === true || titleMask.wrapped || reasonMask?.wrapped === true
  const actions = workerApprovalActions(item.options)
  // Emit allowForSession only alongside at least one v1 action so older clients never see an empty card.
  const allowForSession =
    !wrapped && actions.length > 0 && workerApprovalAllowsForSession(item.options)
  const open: WorkerApprovalPayload = {
    v: 1,
    approvalId: input.approvalId,
    state: 'open',
    worker: input.worker,
    summary: {
      title: titleMask.value,
      ...(item.isCommand !== undefined ? { isCommand: item.isCommand } : {}),
      ...(item.toolName ? { tool: replaceWrappedDispatchCapabilities(item.toolName).value } : {}),
      detail,
      reason: reasonMask?.value ?? null
    },
    // Refuse automatic allow whenever cross-line capability redaction touched the prompt text.
    allowedActions: wrapped ? actions.filter((action) => action === 'deny') : actions,
    ...(allowForSession ? { allowForSession: true as const } : {}),
    ...(item.personOnly || wrapped ? { personOnly: true } : {})
  }
  return outcome ? redactWorkerApprovalPayload(closedApproval(open, outcome)) : open
}
