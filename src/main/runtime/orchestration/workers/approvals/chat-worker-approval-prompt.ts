/** A chat worker's permission prompt is its own journal item: Orca reads it there and answers it
 *  through the chat's ordinary prompt response, so the worker's chat and Orca share one record. */
import { getStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { structuredAgentSessionPayloadFingerprint } from '../../../../../shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import type { AgentJournalApprovalItem } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { mintAgentSessionOperationId } from '../../mailbox/structured-pointer/structured-pointer-operation-id'
import {
  chatApprovalRedactedAcrossLines,
  workerApprovalDecisionOf,
  workerApprovalOption
} from './worker-approval'
import {
  ORCHESTRATION_APPROVAL_CALLER_PREFIX,
  ORCHESTRATION_COORDINATOR_APPROVAL_CALLER_PREFIX,
  ORCHESTRATION_PERSON_APPROVAL_CALLER_PREFIX,
  type WorkerApprovalAnswerDecision,
  type WorkerApprovalOutcome
} from '../../../../../shared/orchestration/approvals/worker-approval-payload'

export { ORCHESTRATION_APPROVAL_CALLER_PREFIX }

export type ChatWorkerPrompt = { revision: number; body: AgentJournalApprovalItem }
export type ChatWorkerPromptReader = (
  sessionId: string,
  itemId: string
) => Promise<ChatWorkerPrompt | null>

/** The approval item by its journal id, pending or settled; null when the chat has no such item.
 *  Throws when the chat cannot be read, which proves nothing about the prompt. */
export const readChatWorkerPrompt: ChatWorkerPromptReader = async (sessionId, itemId) => {
  const host = getStructuredAgentSessionHost()
  if (!host) {
    throw new Error('No chat host is running.')
  }
  const item = await host.reads.approvalPrompt(sessionId, itemId)
  return item?.body.kind === 'approval' ? { revision: item.revision, body: item.body } : null
}

/** Settled by Orca's own answer, for a coordinator or a person. */
export function answeredByOrca(prompt: ChatWorkerPrompt): boolean {
  const { resolution } = prompt.body
  return (
    resolution.state !== 'pending' &&
    resolution.resolvedBy?.startsWith(ORCHESTRATION_APPROVAL_CALLER_PREFIX) === true
  )
}

/** How a reported chat approval closed, from its journal item; null while it is still open, or when
 *  Orca answered it, since that answer writes its own closing line with the reason. */
export function chatApprovalCloseOutcome(
  prompt: ChatWorkerPrompt | null
): WorkerApprovalOutcome | null {
  const resolution = prompt?.body.resolution
  if (resolution?.state === 'pending' || (prompt && answeredByOrca(prompt))) {
    return null
  }
  return recordedOutcome(prompt, resolution?.state === 'resolved' ? 'worker-chat' : 'unknown')
}

/** The outcome of Orca's own answer from before `appStartedAt`, whose closing line a restart cut off;
 *  null for a later answer, which still writes its own. */
export function interruptedOrcaAnswerOutcome(
  prompt: ChatWorkerPrompt | null,
  appStartedAt: number
): WorkerApprovalOutcome | null {
  const { state, resolvedBy, resolvedAt } = prompt?.body.resolution ?? {}
  if (
    state !== 'resolved' ||
    !resolvedBy?.startsWith(ORCHESTRATION_APPROVAL_CALLER_PREFIX) ||
    typeof resolvedAt !== 'number' ||
    resolvedAt >= appStartedAt
  ) {
    return null
  }
  return recordedOutcome(
    prompt,
    resolvedBy.startsWith(ORCHESTRATION_COORDINATOR_APPROVAL_CALLER_PREFIX)
      ? 'coordinator'
      : resolvedBy.startsWith(ORCHESTRATION_PERSON_APPROVAL_CALLER_PREFIX)
        ? 'person'
        : 'unknown'
  )
}

/** The journal keeps the decision, never a reason. */
function recordedOutcome(
  prompt: ChatWorkerPrompt | null,
  by: WorkerApprovalOutcome['by']
): WorkerApprovalOutcome {
  const decided = prompt ? workerApprovalDecisionOf(prompt.body) : { decision: null }
  return { by, ...decided, reason: null, reasonDelivered: false }
}

export type ChatWorkerApprovalAnswer =
  | { ok: true; prompt: ChatWorkerPrompt; optionLabel: string }
  | {
      ok: false
      code:
        | 'approval_not_open'
        | 'approval_option_missing'
        | 'approval_refused'
        | 'approval_requires_person'
      message: string
    }

/** Why an agent's allow was refused: the worker's own agent says only a person may approve it. */
export function personOnlyMessage(approvalId: string): string {
  return `The worker's agent lets only a person approve ${approvalId}, so it stays with the user. You can deny it with a reason, or leave it.`
}

/** Answer as Orca with the one option the decision may pick; the chat checks the revision it read. */
export async function answerChatWorkerApproval(input: {
  sessionId: string
  approvalId: string
  dispatchId: string
  decision: WorkerApprovalAnswerDecision
  /** An agent answers for the coordinator: the agent's person-only prompts stay with the person. */
  byAgent?: boolean
  readPrompt?: ChatWorkerPromptReader
}): Promise<ChatWorkerApprovalAnswer> {
  const { sessionId, approvalId, decision } = input
  const read = input.readPrompt ?? readChatWorkerPrompt
  const prompt = await read(sessionId, approvalId).catch(() => undefined)
  if (prompt === undefined) {
    return {
      ok: false,
      code: 'approval_refused',
      message: `Orca could not read the worker's chat, so ${approvalId} was not answered. Try again.`
    }
  }
  const notOpen: ChatWorkerApprovalAnswer = {
    ok: false,
    code: 'approval_not_open',
    message: `Approval ${approvalId} is no longer open; nothing was answered.`
  }
  if (!prompt) {
    return notOpen
  }
  // A prompt answered meanwhile is not open, whoever may answer it.
  const open = prompt.body.resolution.state === 'pending'
  const allows = decision === 'allow' || decision === 'allowForSession'
  if (open && decision === 'allowForSession' && input.byAgent) {
    return {
      ok: false,
      code: 'approval_requires_person',
      message: `Only a person can allow ${approvalId} for this session, from Orca or the worker itself. You can allow it once or deny it with a reason, or leave it for the person.`
    }
  }
  if (
    open &&
    allows &&
    (chatApprovalRedactedAcrossLines(prompt.body) || (input.byAgent && prompt.body.personOnly))
  ) {
    return { ok: false, code: 'approval_requires_person', message: personOnlyMessage(approvalId) }
  }
  const option = workerApprovalOption(prompt.body.options, decision)
  if (!option) {
    if (!open) {
      return notOpen
    }
    return {
      ok: false,
      code: 'approval_option_missing',
      message:
        decision === 'deny'
          ? `Approval ${approvalId} offers no way to refuse just this request, so Orca will not pick one. A person must answer it on the worker.`
          : decision === 'allowForSession'
            ? `Approval ${approvalId} offers no way to allow it for this session. A person must answer it on the worker.`
            : `Approval ${approvalId} offers no way to allow just this request. A person must answer it on the worker.`
    }
  }
  // The worker's chat names who answered: the coordinator, or a person in its chat.
  const callerKey = `${input.byAgent ? ORCHESTRATION_COORDINATOR_APPROVAL_CALLER_PREFIX : ORCHESTRATION_PERSON_APPROVAL_CALLER_PREFIX}${input.dispatchId}`
  const { resolution } = prompt.body
  // A retry of this Dispatch's own answer: the same receipt, and no second effect.
  if (
    resolution.state === 'resolved' &&
    resolution.resolvedBy === callerKey &&
    resolution.selectedOptionId === option.id
  ) {
    return { ok: true, prompt, optionLabel: option.label }
  }
  const host = getStructuredAgentSessionHost()
  const fence = host?.deps.store.getConversation(sessionId)?.currentFence
  if (resolution.state !== 'pending' || !host || fence === undefined) {
    return notOpen
  }
  const fields = { itemId: approvalId, expectedRevision: prompt.revision, optionId: option.id }
  const result = await host.mutations.respondToPrompt(
    { callerKey },
    {
      envelope: {
        sessionId,
        clientOperationId: mintAgentSessionOperationId(Date.now()),
        expectedRuntimeFence: fence,
        payloadFingerprint: structuredAgentSessionPayloadFingerprint({
          method: 'agentSession.respondTo:approval',
          sessionId,
          fields
        })
      },
      kind: 'approval',
      ...fields
    }
  )
  if (!result.ok) {
    // Answered meanwhile, in the worker's chat or by another call: not this call's refusal.
    const now = await read(sessionId, approvalId).catch(() => null)
    return now && now.body.resolution.state !== 'pending'
      ? notOpen
      : {
          ok: false,
          code: 'approval_refused',
          message: `The worker's chat did not take the answer to ${approvalId}: ${result.refusal.message}`
        }
  }
  // A same-option answer already on record also succeeds; it is this call's only if Orca recorded it here.
  if (result.value.resolution.resolvedBy !== callerKey) {
    return notOpen
  }
  return { ok: true, prompt, optionLabel: option.label }
}
