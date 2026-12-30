import type { RuntimeOrchestrationPart } from '../../../../orchestration/runtime-orchestration-part'
import { defineOrchestrationMethod } from '../access/orchestration-method-access'
import { ApprovalAnswerParams } from '../../../../../../shared/rpc-contract/orchestration/orchestration-approval-answer-params'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import { structuredMailboxCustody } from '../../../../orchestration/mailbox/routing/structured-session-mail-target'
import {
  answerChatWorkerApproval,
  chatApprovalCloseOutcome,
  readChatWorkerPrompt
} from '../../../../orchestration/workers/approvals/chat-worker-approval-prompt'
import { workerApprovalPayload } from '../../../../orchestration/workers/approvals/worker-approval'
import {
  closedApproval,
  type WorkerApprovalAnswerDecision,
  type WorkerApprovalDecision
} from '../../../../../../shared/orchestration/approvals/worker-approval-payload'
import { closeReportedApproval } from '../../../../orchestration/workers/approvals/worker-approval-report'
import {
  reportWorkerApprovalClosed,
  stopReportId
} from '../../../../orchestration/workers/turn-stops/worker-turn-stop-report'
import { allowReasonMailId } from '../../../../orchestration/db/messages/approval-reason-mail'
import type { z } from 'zod'
import type {
  DispatchContextRow,
  MessageRow
} from '../../../../orchestration/db/orchestration-records'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { isEquivalentPaneKey } from '../../../../orchestration/db/pane-key-match'
import { currentRunCoordinatorOrcaSessionId } from '../../../../orchestration/db/runs/run-coordinator-orca-session'
import {
  runBoundToCoordinator,
  sessionCallerOf
} from '../../../../orchestration/addressing/orchestration-caller-identity'
import { activeCreatorDispatch } from '../../../../orchestration/workers/reports/dispatch-report-mailbox'
import {
  currentCoordinatorAddress,
  type CoordinatorLivenessRuntime
} from '../runs/displaced-coordinator'
import type { AgentMailPart } from '../../../../orchestration/mailbox/agent-mail-part'
import type { AgentWorkersPart } from '../../../../orchestration/workers/agent-workers-part'
import type { RpcContext } from '../../../core'
import { isCallerUnverified } from '../messaging/sender-proof'
import { workerApprovalAccess, type WorkerApprovalAccess } from '../access/worker-approval-access'
import {
  formatOrcaSessionAddress,
  parseOrcaSessionAddress
} from '../../../../../../shared/agent-session/identity/orca-session-address'
import { replaceWrappedDispatchCapabilities } from '../../../../orchestration/terminal-authority/views/worker-terminal-redaction'

export type WorkerApprovalAnswerReceipt = {
  approvalId: string
  dispatchId: string
  decision: WorkerApprovalAnswerDecision
  /** The worker's own label for the option Orca picked. */
  option: string
  /** The agent's answer could not carry the reason, so Orca queued it on the original dispatch. */
  reasonMessageId: string | null
}

export const ORCHESTRATION_WORKER_APPROVAL_METHODS = [
  defineOrchestrationMethod({
    name: 'orchestration.approvalAnswer',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: ApprovalAnswerParams,
    access: {
      kind: 'writes',
      caller: 'from',
      targets: { dispatch: 'dispatch' },
      rule: workerApprovalAccess
    },
    handler: (params, ctx, access) => answerWorkerApproval(params, ctx, access)
  })
]

type ApprovalAnswerRuntime = CoordinatorLivenessRuntime &
  Parameters<typeof isCallerUnverified>[0] & {
    parts: {
      orchestration: Pick<RuntimeOrchestrationPart, 'getOrchestrationDb'>
      mail: Pick<AgentMailPart, 'notifyMessageArrived'>
      workers: Pick<AgentWorkersPart, 'terminalWorkerApprovals'>
    }
  }

/** Answers a worker's open approval as Orca, and closes the card at once when the prompt is already
 *  gone; the access check decided who may answer and with what reason. */
export async function answerWorkerApproval(
  params: z.infer<typeof ApprovalAnswerParams>,
  ctx: {
    runtime: ApprovalAnswerRuntime
    orchestrationCaller?: RpcContext['orchestrationCaller']
    orchestrationCompatibilityEvidence?: RpcContext['orchestrationCompatibilityEvidence']
  },
  access: WorkerApprovalAccess
): Promise<WorkerApprovalAnswerReceipt> {
  const { runtime } = ctx
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const dispatch = db.dispatches.getDispatchContextById(params.dispatch)
  const worker = dispatch?.assignee_handle
  if (!dispatch || !worker || dispatch.status !== 'dispatched') {
    throw new OrchestrationError(
      'dispatch_inactive',
      `Dispatch ${params.dispatch} is not running, so it has no prompt to answer.`,
      { effectsApplied: false }
    )
  }
  const notify = (handle: string, type: string): void =>
    runtime.parts.mail.notifyMessageArrived(handle, type)
  const selfAnswered = isReportMailboxCaller(
    runtime,
    db,
    dispatch,
    params.from,
    ctx.orchestrationCaller,
    access
  )
  const custody = structuredMailboxCustody(`dispatch:${dispatch.id}`, db)
  // Orca can't tell whether this is a chat worker: answering or closing either way could be wrong.
  if (
    custody === 'unverifiable' &&
    !runtime.parts.workers.terminalWorkerApprovals.isHeld(params.prompt)
  ) {
    throw new OrchestrationError(
      'approval_refused',
      `Orca could not read the worker's chat, so ${params.prompt} was not answered. Try again.`,
      { effectsApplied: false }
    )
  }
  const outcomeDecision: WorkerApprovalDecision = params.decision === 'deny' ? 'deny' : 'allow'
  // A chat worker's prompt is its journal item; a terminal worker's is its waiting hook, if any.
  if (typeof custody !== 'object') {
    const answered = await runtime.parts.workers.terminalWorkerApprovals.answer({
      dispatchId: dispatch.id,
      approvalId: params.prompt,
      decision: params.decision,
      // Claude gives the model this text word for word, and the turn continues.
      message: access.reason ?? 'Denied by the owner.'
    })
    if (!answered.ok) {
      // A prompt Orca no longer holds (a restart, an ended hook) can never close on its own.
      if (
        answered.code === 'approval_not_open' &&
        !runtime.parts.workers.terminalWorkerApprovals.isHeld(params.prompt)
      ) {
        closeReportedApproval(
          db,
          dispatch,
          params.prompt,
          { by: 'unknown', decision: null, reason: null, reasonDelivered: true },
          { notify }
        )
      }
      throw new OrchestrationError(answered.code, answered.message, { effectsApplied: false })
    }
    // Claude's hook deny carries the coordinator's message; allows and keystroke answers mail it.
    const reasonDelivered = answered.reasonDelivered ?? params.decision === 'deny'
    const reasonMessage = reasonDelivered
      ? null
      : mailApprovalReason(params, ctx, access, dispatch, answered.approval.summary.title)
    reportWorkerApprovalClosed(
      db,
      dispatch,
      {
        from: worker,
        selfAnswered,
        approval: closedApproval(answered.approval, {
          by: access.answeredBy,
          decision: outcomeDecision,
          reason: reasonDelivered || access.answeredBy === 'coordinator' ? access.reason : null,
          reasonDelivered
        })
      },
      { notify }
    )
    return {
      approvalId: params.prompt,
      dispatchId: dispatch.id,
      decision: params.decision,
      option: answered.optionLabel ?? (outcomeDecision === 'deny' ? 'Deny' : 'Allow'),
      reasonMessageId: reasonMessage?.id ?? null
    }
  }
  const answered = await answerChatWorkerApproval({
    sessionId: custody.sessionId,
    approvalId: params.prompt,
    dispatchId: dispatch.id,
    decision: params.decision,
    byAgent: access.answeredBy === 'coordinator'
  })
  if (!answered.ok) {
    // Answered in the worker's own chat, or gone: say so now, not at the worker's next turn edge.
    if (answered.code === 'approval_not_open') {
      // An unreadable chat proves nothing about the prompt.
      const prompt = await readChatWorkerPrompt(custody.sessionId, params.prompt).catch(
        () => undefined
      )
      const outcome = prompt === undefined ? null : chatApprovalCloseOutcome(prompt)
      if (outcome) {
        closeReportedApproval(db, dispatch, params.prompt, outcome, { notify })
      }
    }
    throw new OrchestrationError(answered.code, answered.message, { effectsApplied: false })
  }
  // Chat prompts take no message.
  const reasonMessage = mailApprovalReason(
    params,
    ctx,
    access,
    dispatch,
    answered.prompt.body.displayName ?? answered.prompt.body.title
  )
  reportWorkerApprovalClosed(
    db,
    dispatch,
    {
      from: worker,
      selfAnswered,
      approval: workerApprovalPayload({
        approvalId: params.prompt,
        item: answered.prompt.body,
        worker: {
          handle: worker,
          dispatchId: dispatch.id,
          taskId: dispatch.task_id
        },
        outcome: {
          by: access.answeredBy,
          decision: outcomeDecision,
          ...(params.decision === 'allowForSession' ? { forSession: true as const } : {}),
          reason: access.answeredBy === 'coordinator' ? access.reason : null,
          reasonDelivered: false
        }
      })
    },
    { notify }
  )
  return {
    approvalId: params.prompt,
    dispatchId: dispatch.id,
    decision: params.decision,
    option: answered.optionLabel,
    reasonMessageId: reasonMessage?.id ?? null
  }
}

/** A coordinator's reason the agent's answer could not carry goes to the worker as mail. An allow
 *  reason is only offered while the dispatch runs; a deny reason is always sent. */
function mailApprovalReason(
  params: z.infer<typeof ApprovalAnswerParams>,
  {
    runtime,
    orchestrationCaller,
    orchestrationCompatibilityEvidence
  }: {
    runtime: Parameters<typeof isCallerUnverified>[0] & {
      parts: { mail: Pick<AgentMailPart, 'notifyMessageArrived'> }
    }
    orchestrationCaller?: RpcContext['orchestrationCaller']
    orchestrationCompatibilityEvidence?: RpcContext['orchestrationCompatibilityEvidence']
  },
  access: WorkerApprovalAccess,
  dispatch: DispatchContextRow,
  title: string
): MessageRow | null {
  if (access.answeredBy !== 'coordinator' || !access.reason) {
    return null
  }
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const allowed = params.decision !== 'deny'
  // Answering the prompt may let the worker report before the answer returns.
  if (allowed && db.dispatches.getDispatchContextById(dispatch.id)?.status !== 'dispatched') {
    return null
  }
  const id = allowed
    ? allowReasonMailId(dispatch.id, params.prompt)
    : stopReportId(dispatch.id, `approval:${params.prompt}:reason`)
  const from =
    params.from ??
    (orchestrationCaller?.orcaSessionId
      ? formatOrcaSessionAddress(orchestrationCaller.orcaSessionId)
      : `run:${dispatch.run_id}`)
  const message =
    db.inbox.getMessageById(id) ??
    db.messages.insertMessage({
      id,
      from,
      senderUnverified: isCallerUnverified(
        runtime,
        from,
        runtime.parts.records.getTerminalPaneKey(from),
        {
          orchestrationCaller,
          orchestrationCompatibilityEvidence
        }
      ),
      to: `dispatch:${dispatch.id}`,
      subject: `${allowed ? 'Allowed' : 'Denied'}: ${replaceWrappedDispatchCapabilities(title).value}`,
      body: access.reason,
      runId: dispatch.run_id
    })
  runtime.parts.mail.notifyMessageArrived(message.to_handle, message.type)
  return message
}

/** True only when the answering caller owns the mailbox that receives this approval's close note. */
function isReportMailboxCaller(
  runtime: CoordinatorLivenessRuntime,
  db: OrchestrationDb,
  dispatch: DispatchContextRow,
  from: string | undefined,
  orchestrationCaller: RpcContext['orchestrationCaller'],
  access: WorkerApprovalAccess
): boolean {
  if (access.answeredBy !== 'coordinator' || orchestrationCaller?.kind === 'peer') {
    return false
  }
  const sessionCaller = sessionCallerOf(orchestrationCaller)
  const creator = activeCreatorDispatch(db, dispatch)
  if (creator) {
    if (sessionCaller) {
      return (
        creator.assignee_handle === sessionCaller.address ||
        (sessionCaller.terminalHandle !== null &&
          creator.assignee_handle === sessionCaller.terminalHandle) ||
        (sessionCaller.paneKey !== null &&
          creator.assignee_pane_key !== null &&
          isEquivalentPaneKey(creator.assignee_pane_key, sessionCaller.paneKey))
      )
    }
    return from !== undefined && creator.assignee_handle === from
  }
  const run = db.runs.getRun(dispatch.run_id)
  if (!run || run.legacy === 1) {
    return false
  }
  if (sessionCaller && runBoundToCoordinator(run, sessionCaller)) {
    return true
  }
  // The stored handle stays a valid name after a restart: run-show still prints it.
  const coordinatorNames = [run.coordinator_handle, currentCoordinatorAddress(runtime, db, run)]
  if (sessionCaller) {
    return (
      coordinatorNames.includes(sessionCaller.address) ||
      (sessionCaller.terminalHandle !== null &&
        coordinatorNames.includes(sessionCaller.terminalHandle))
    )
  }
  if (!from) {
    return false
  }
  const fromSession = parseOrcaSessionAddress(from)
  return (
    (fromSession !== null && currentRunCoordinatorOrcaSessionId(run) === fromSession) ||
    coordinatorNames.includes(from)
  )
}
