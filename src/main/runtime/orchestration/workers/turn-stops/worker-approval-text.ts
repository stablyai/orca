/** What a coordinator is told about a worker's permission prompt: who may answer, and how it closed. */
import {
  workerApprovalOfferedDecisions,
  type WorkerApprovalAnswerDecision,
  type WorkerApprovalPayload
} from '../../../../../shared/orchestration/approvals/worker-approval-payload'
import { ORCA_SESSION_ADDRESS_PREFIX } from '../../../../../shared/agent-session/identity/orca-session-address-prefix'
import { replaceWrappedDispatchCapabilities } from '../../terminal-authority/views/worker-terminal-redaction'

export function describeApprovalAction(action: WorkerApprovalAnswerDecision): string {
  return action === 'allow'
    ? 'Allow'
    : action === 'allowForSession'
      ? 'Allow for this session'
      : 'Deny'
}

export function describeOfferedActions(approval: WorkerApprovalPayload): string {
  return workerApprovalOfferedDecisions(approval).map(describeApprovalAction).join('/')
}

/** A helper's prompt is held from the worker's terminal: Claude shows it there only after Orca lets go. */
export function describeHelperHold(chatCoordinator: boolean | undefined): string {
  return `${chatCoordinator ? 'The user has been shown it in your chat. ' : ''}A helper agent inside the worker asked, so the worker's terminal shows it only if nobody answers in Orca within 2 minutes.`
}

/** With the user's setting on: the coordinator may answer too, and the first answer wins. */
export function describeCoordinatorAnswer(
  approval: WorkerApprovalPayload,
  { dispatchId, chatCoordinator }: { dispatchId: string; chatCoordinator?: boolean }
): string[] {
  const { approvalId, personOnly, worker, fromHelper } = approval
  const offered = workerApprovalOfferedDecisions(approval)
  const shown = describeOfferedActions(approval)
  const where = worker.handle.startsWith(ORCA_SESSION_ADDRESS_PREFIX)
    ? ` in the worker's chat`
    : ` in the worker's terminal`
  const approveOnce = offered.includes('allow') && !personOnly
  const approveForSession = offered.includes('allowForSession') && !personOnly
  const approve = approveOnce || approveForSession
  const deny = offered.includes('deny')
  const approveBase = `orchestration approve --dispatch ${dispatchId} --prompt ${approvalId} --reason '<reason>'`
  const commands = [
    ...(approveOnce ? [`\`${approveBase}\``] : []),
    ...(approveForSession ? [`\`${approveBase} --for-session\` (allow for this session)`] : []),
    ...(deny
      ? [
          `\`orchestration deny --dispatch ${dispatchId} --prompt ${approvalId} --reason '<what to do instead>'\``
        ]
      : [])
  ]
  const how = approve
    ? deny
      ? 'You can approve or deny it, with a reason:'
      : 'You can approve it, with a reason:'
    : `${personOnly ? "The worker's agent lets only a person approve this one." : 'Orca cannot approve this one.'}${deny ? ' You can deny it, with a reason:' : ''}`
  return [
    fromHelper
      ? `${describeHelperHold(chatCoordinator)} ${how}`
      : `The user has been shown ${shown}${chatCoordinator ? '' : where} too; whoever answers first wins. ${how}`,
    ...commands,
    'Or leave it for the user and carry on with other work.'
  ]
}

const CLOSED_BY: Record<NonNullable<WorkerApprovalPayload['outcome']>['by'], string> = {
  person: 'by a person in Orca',
  coordinator: 'by the coordinator',
  'worker-chat': "in the worker's own chat",
  'worker-terminal': "in the worker's terminal",
  auto: "by the worker's agent on its own (its 2:00 timeout)",
  'terminal-only': "for Orca; a person must answer it in the worker's terminal",
  'worker-ended': 'because its worker ended',
  unknown: 'without an answer Orca can name'
}

export function describeApprovalClosed(approval: WorkerApprovalPayload): string {
  const { outcome, approvalId, worker } = approval
  const allowed = outcome?.decision === 'allow'
  const decision = allowed
    ? outcome?.forSession
      ? 'Allowed for this session'
      : 'Allowed'
    : outcome?.decision === 'deny'
      ? 'Denied'
      : 'Closed'
  const title = replaceWrappedDispatchCapabilities(approval.summary.title).value
  const reason = outcome?.reason ? replaceWrappedDispatchCapabilities(outcome.reason).value : null
  return [
    `${decision} ${CLOSED_BY[outcome?.by ?? 'unknown']}: approval ${approvalId} of worker ${worker.handle} (${title}).`,
    ...(reason
      ? [
          `Reason: ${reason}`,
          ...(outcome?.reasonDelivered
            ? []
            : [
                allowed
                  ? "The agent's answer could not carry the reason, so it is only offered to the worker as mail while the dispatch runs."
                  : "The agent's answer could not carry the reason, so it was sent to the worker as mail."
              ])
        ]
      : []),
    outcome?.by === 'terminal-only'
      ? "Tell the user to answer it in the worker's terminal."
      : 'Nothing to do unless the worker stays stuck.'
  ].join('\n')
}
