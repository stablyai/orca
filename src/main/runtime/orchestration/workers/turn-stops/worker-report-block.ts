import { agentJournalItemKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { CODEX_AUTO_REVIEW_COMPLETED_FRAME } from '#shared/agent-session/requests/approvals/codex-auto-review-denial'
import { parseShellArgs, UnclosedShellQuoteError } from '#shared/shell-args'
import { asPlainRecord } from '#shared/validation/plain-record'
import { codexTurnLifecycleIdentity } from '../../../../codex/structured/journal/codex-structured-journal-translation-turns'
import type { DispatchContextRow } from '../../db/orchestration-records'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { isOpen, parsePayload } from './chat-worker-usage-limit-stall-report'
import { presenceReportId } from './worker-turn-stop-report'
import { reportBlockText, type ReportBlock } from './worker-turn-stop-wording'

// Recognize the launch preamble only. Never execute a command or recover report text from a preview.
function reportCommand(command: string, from: string, dispatch: DispatchContextRow): boolean {
  try {
    if (!command.includes('worker_done')) {
      return false
    }
    let args = parseShellArgs(command)
    if (args.length === 3 && /(?:^|[/\\])(?:ba|z)?sh$/.test(args[0]) && /^-l?c$/.test(args[1])) {
      args = parseShellArgs(args[2])
    }
    if (
      /^(?:powershell|pwsh)(?:\.exe)?$/i.test(args[0]?.split(/[/\\]/).pop() ?? '') &&
      args.at(-2)?.toLowerCase() === '-command'
    ) {
      args = parseShellArgs(args.at(-1) ?? '')
      if (args[0] === '&') {
        args.shift()
      }
    }
    if (
      !/(?:^|[/\\])orca(?:-dev|-ide)?(?:\.exe|\.cmd)?$/i.test(args[0]) ||
      args[1] !== 'orchestration' ||
      args[2] !== 'send'
    ) {
      return false
    }
    const flags = new Map<string, string>()
    for (let i = 3; i < args.length; i += 2) {
      const key = args[i]
      if (!/^--[a-z-]+$/.test(key) || flags.has(key) || args[i + 1] === undefined) {
        return false
      }
      flags.set(key, args[i + 1])
    }
    return (
      flags.get('--from') === from &&
      flags.get('--type') === 'worker_done' &&
      flags.get('--task-id') === dispatch.task_id &&
      flags.get('--dispatch-id') === dispatch.id
    )
  } catch (error) {
    if (error instanceof UnclosedShellQuoteError) {
      return false
    }
    throw error
  }
}

export function reportBlockForTurn(
  items: readonly AgentJournalRenderItem[],
  sessionId: string,
  turnId: string,
  from: string,
  dispatch: DispatchContextRow
): ReportBlock | undefined {
  const turnKey = agentJournalItemKey(codexTurnLifecycleIdentity(sessionId, turnId))
  const calls = new Map<string, string>()
  const warnings = new Map<string, Set<string>>()
  const reviews = new Map<string, Record<string, unknown>>()
  for (const { body, turnScope } of items) {
    if (turnScope?.kind !== 'turn' || turnScope.turnItemId !== turnKey) {
      continue
    }
    if (body.kind === 'tool-call' && body.callId) {
      const command = asPlainRecord(body.input)?.command
      if (typeof command === 'string' && reportCommand(command, from, dispatch)) {
        if (body.state !== 'failed') {
          return undefined
        }
        calls.set(body.callId, command)
      }
    }
    const frame = body.kind === 'status' ? body.providerFrame : undefined
    if (frame?.provider !== 'codex' || frame.payload.truncated) {
      continue
    }
    const { kind, payload } = frame
    if (kind !== CODEX_AUTO_REVIEW_COMPLETED_FRAME && kind !== 'notification:guardianWarning') {
      continue
    }
    const data = parsePayload(payload.head)
    if (!data || typeof data.threadId !== 'string' || !data.threadId) {
      continue
    }
    if (kind === 'notification:guardianWarning') {
      if (typeof data.message !== 'string') {
        continue
      }
      const set = warnings.get(data.threadId) ?? new Set<string>()
      set.add(data.message)
      warnings.set(data.threadId, set)
    } else if (data.turnId === turnId && typeof data.reviewId === 'string' && data.reviewId) {
      reviews.set(data.reviewId, data)
    }
  }
  if (!calls.size) {
    return undefined
  }
  if (calls.size !== 1) {
    return 'unknown'
  }
  const [[id, command]] = calls
  const matches = [...reviews.values()].filter((row) => row.targetItemId === id)
  if (matches.length !== 1) {
    return 'unknown'
  }
  return classifyReview(matches[0], command, warnings)
}

function classifyReview(
  row: Record<string, unknown>,
  command: string,
  warnings: Map<string, Set<string>>
): ReportBlock {
  const review = asPlainRecord(row.review)
  const action = asPlainRecord(row.action)
  if (review?.status !== 'denied' || action?.type !== 'command' || action.command !== command) {
    return 'unknown'
  }
  if (
    typeof review.riskLevel === 'string' &&
    ['low', 'medium', 'high', 'critical'].includes(review.riskLevel) &&
    typeof review.userAuthorization === 'string' &&
    ['unknown', 'low', 'medium', 'high'].includes(review.userAuthorization)
  ) {
    return 'denied'
  }
  // A policy denial can quote the same failure text. Require the provider warning and absent verdict fields.
  const reason = review.rationale
  return review.riskLevel === null &&
    review.userAuthorization === null &&
    typeof reason === 'string' &&
    /^Automatic approval review failed: unexpected status 502\b/.test(reason) &&
    typeof row.threadId === 'string' &&
    warnings.get(row.threadId)?.has(reason)
    ? 'unavailable'
    : 'unknown'
}

// Show only the current rest's actual escalation, never a previous turn's diagnosis.
export function shownReportBlock(
  db: OrchestrationDb,
  dispatch: DispatchContextRow & { reportedRest?: number | null }
) {
  if (!isOpen(dispatch) || dispatch.reportedRest == null) {
    return {}
  }
  const mail = db.inbox.getMessageById(presenceReportId(dispatch.id, dispatch.reportedRest))
  const payload = parsePayload(mail?.payload ?? null)
  const block = payload?.reportBlock
  if (
    payload?.dispatchId !== dispatch.id ||
    payload.taskId !== dispatch.task_id ||
    payload.handle !== dispatch.assignee_handle ||
    payload.stopReason !== 'finished' ||
    mail?.type !== 'escalation' ||
    (block !== 'denied' && block !== 'unavailable' && block !== 'unknown')
  ) {
    return {}
  }
  return { reportBlock: reportBlockText(block) }
}
