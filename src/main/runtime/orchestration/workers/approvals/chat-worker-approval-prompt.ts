/** A chat worker's permission prompt is its own journal item: Orca reads it there and answers it
 *  through the chat's ordinary prompt response, so the worker's chat and Orca share one record. */
import { getStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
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
  type WorkerApprovalDecision,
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
  const item = await host.approvalPrompt(sessionId, itemId)
  return item?.body.kind === 'approval' ? { revision: item.revision, body: item.body } : null
}

/** How a reported chat approval closed, from its journal item; null while it is still open, or when
 *  Orca answered it, since that answer writes its own closing line with the reason. */
export function chatApprovalCloseOutcome(
  prompt: ChatWorkerPrompt | null
): WorkerApprovalOutcome | null {
  const resolution = prompt?.body.resolution
  if (
    resolution?.state === 'pending' ||
    resolution?.resolvedBy?.startsWith(ORCHESTRATION_APPROVAL_CALLER_PREFIX)
  ) {
    return null
  }
  return {
    by: resolution?.state === 'resolved' ? 'worker-chat' : 'unknown',
    decision: prompt ? workerApprovalDecisionOf(prompt.body) : null,
    reason: null,
    reasonDelivered: false
  }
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

export type ChatApprovalHost = Pick<
  StructuredAgentSessionHost,
  'approvalPrompt' | 'respondToPrompt'
> & {
  deps: {
    store: { getConversation(sessionId: string): { currentFence?: number } | null | undefined }
  }
}

/** Answer as Orca with the one option the decision may pick; the chat checks the revision it read. */
export async function answerChatApproval(input: {
  sessionId: string
  approvalId: string
  callerKey: string
  decision: WorkerApprovalDecision
  feedback?: string
  readPrompt?: ChatWorkerPromptReader
  prompt?: ChatWorkerPrompt
  host?: ChatApprovalHost
}): Promise<ChatWorkerApprovalAnswer> {
  const { sessionId, approvalId, callerKey, decision } = input
  const read: ChatWorkerPromptReader =
    input.readPrompt ??
    (input.host
      ? async (sid, itemId) => {
          const item = await input.host!.approvalPrompt(sid, itemId)
          return item?.body.kind === 'approval'
            ? { revision: item.revision, body: item.body }
            : null
        }
      : readChatWorkerPrompt)
  const prompt =
    input.prompt !== undefined
      ? input.prompt
      : await read(sessionId, approvalId).catch(() => undefined)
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
  const option = workerApprovalOption(prompt.body.options, decision)
  if (!option) {
    return {
      ok: false,
      code: 'approval_option_missing',
      message:
        decision === 'deny'
          ? `Approval ${approvalId} offers no way to refuse just this request, so Orca will not pick one. A person must answer it on the worker.`
          : `Approval ${approvalId} offers no way to allow just this request. A person must answer it on the worker.`
    }
  }
  const { resolution } = prompt.body
  // A retry of this caller's own answer: the same receipt, and no second effect.
  if (
    resolution.state === 'resolved' &&
    resolution.resolvedBy === callerKey &&
    resolution.selectedOptionId === option.id
  ) {
    return { ok: true, prompt, optionLabel: option.label }
  }
  const host = input.host ?? getStructuredAgentSessionHost()
  const fence = host?.deps.store.getConversation(sessionId)?.currentFence
  if (resolution.state !== 'pending' || !host || fence === undefined) {
    return notOpen
  }
  const feedback =
    decision === 'deny' && prompt.body.declineFeedback && input.feedback?.trim()
      ? input.feedback.trim()
      : undefined
  const fields = {
    itemId: approvalId,
    expectedRevision: prompt.revision,
    optionId: option.id,
    ...(feedback ? { feedback } : {})
  }
  let result: Awaited<ReturnType<ChatApprovalHost['respondToPrompt']>>
  try {
    result = await host.respondToPrompt(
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
  } catch (error) {
    const now = await read(sessionId, approvalId).catch(() => undefined)
    if (now === null || (now !== undefined && now.body.resolution.state !== 'pending')) {
      return notOpen
    }
    const reason = error instanceof Error ? error.message : String(error)
    return {
      ok: false,
      code: 'approval_refused',
      message: `The worker's chat did not take the answer to ${approvalId}: ${reason}`
    }
  }
  if (!result.ok) {
    // Answered or removed meanwhile, in the chat or by another call: not this call's refusal.
    const now = await read(sessionId, approvalId).catch(() => undefined)
    return now === null || (now !== undefined && now.body.resolution.state !== 'pending')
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

/** Answer a chat worker's approval as Orca, keeping person-only prompts with the user. */
export async function answerChatWorkerApproval(input: {
  sessionId: string
  approvalId: string
  dispatchId: string
  decision: WorkerApprovalDecision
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
  if (!prompt) {
    return {
      ok: false,
      code: 'approval_not_open',
      message: `Approval ${approvalId} is no longer open; nothing was answered.`
    }
  }
  // A prompt answered meanwhile is not open, whoever may answer it.
  if (
    prompt.body.resolution.state === 'pending' &&
    decision === 'allow' &&
    (chatApprovalRedactedAcrossLines(prompt.body) || (input.byAgent && prompt.body.personOnly))
  ) {
    return { ok: false, code: 'approval_requires_person', message: personOnlyMessage(approvalId) }
  }
  // The worker's chat names who answered: the coordinator, or a person in its chat.
  const callerKey = `${input.byAgent ? ORCHESTRATION_COORDINATOR_APPROVAL_CALLER_PREFIX : ORCHESTRATION_PERSON_APPROVAL_CALLER_PREFIX}${input.dispatchId}`
  return answerChatApproval({
    sessionId,
    approvalId,
    callerKey,
    decision,
    readPrompt: read,
    prompt
  })
}
