import { basename } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { z } from 'zod'
import type { RpcContext } from '../../../../core'
import { ChatArchiveRestoreParams } from '../../../../../../../shared/rpc-contract/orchestration/orchestration-chat-move-params'
import { CreateParams } from '../../../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-params'
import { structuredAgentSessionCreateParams } from '../../../../../../../shared/agent-session/lifecycle/operations/structured-agent-session-create'
import { getAppEnvironment } from '../../../../../../../shared/app-lifecycle/app-environment'
import { OrchestrationError } from '../../../../../orchestration/orchestration-error'
import { restoreSessionArchive } from '../../../../../orchestration/workers/session-archive/session-archive-restore'
import { agentHistoryRoots } from '../../../../../orchestration/workers/session-archive/worker-turn-archiving'
import { getStructuredAgentSessionHost } from '../../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { forgetChatLeftBehind } from './chat-move-homecoming'
import { handleStructuredAgentSessionCreate } from '../../../structured-sessions/creation/structured-agent-session-create-handler'
import { defineOrchestrationMethod } from '../../access/orchestration-method-access'
import {
  movedChatOptions,
  movedChatSessionId,
  peerOwnerOf,
  requirePeerMayRestore
} from './chat-move-peer-access'

type RestoreParams = z.infer<typeof ChatArchiveRestoreParams>

export type ChatRestoreReceipt = {
  sessionId: string
  worktreeId: string
  branch: string
  agent: string
}

export const ORCHESTRATION_CHAT_RESTORE_METHODS = [
  defineOrchestrationMethod({
    name: 'orchestration.chatArchiveRestore',
    access: { kind: 'writes', targets: {} },
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ChatArchiveRestoreParams,
    handler: async (params, ctx) => {
      await requirePeerMayRestore(peerOwnerOf(ctx), params)
      return restoreChatHere(params, ctx)
    }
  })
]

/**
 * The target half of a chat move: rebuild the chat's worktree from its archived turn (a new
 * branch at the archived head, the uncommitted work laid back, the transcript where this host's
 * agent resumes it), then open a chat there that resumes the same conversation.
 */
export async function restoreChatHere(
  params: RestoreParams,
  ctx: RpcContext
): Promise<ChatRestoreReceipt> {
  const restored = await restoreSessionArchive({
    runtime: ctx.runtime,
    userDataPath: getAppEnvironment().getPath('userData'),
    roots: agentHistoryRoots(),
    repoSelector: params.repo,
    taskId: params.taskId,
    dispatchId: params.dispatchId,
    generation: params.generation,
    worktreeName: params.worktreeName ?? `chat-${params.dispatchId.slice(-8)}`,
    acceptsAgent: (agent) => agent === 'claude' || agent === 'codex'
  })
  const agent = restored.manifest.launch.agent
  const providerSessionId = restored.manifest.providerSessionId
  // Resume only the conversation the archive carried, never another one already on this host.
  if (
    !providerSessionId ||
    !basename(restored.transcriptPath).endsWith(`${providerSessionId}.jsonl`)
  ) {
    throw new OrchestrationError(
      'session_archive_restore_failed',
      'The archived conversation does not match its record; the chat was not opened.',
      { effectsApplied: true }
    )
  }
  const sessionId = movedChatSessionId(params)
  const existing = getStructuredAgentSessionHost()?.deps.store.getRecord(sessionId)
  if (!existing) {
    await createResumedChat(ctx, {
      sessionId,
      worktreeId: restored.worktreeId,
      agent,
      providerSessionId,
      options: movedChatOptions(params.options)
    })
  }
  if (params.name) {
    await getStructuredAgentSessionHost()
      ?.mutations.setUserConversationName(sessionId, params.name, 'rename')
      .catch(() => undefined)
  }
  return { sessionId, worktreeId: restored.worktreeId, branch: restored.branch, agent }
}

async function createResumedChat(
  ctx: RpcContext,
  chat: {
    sessionId: string
    worktreeId: string
    agent: string
    providerSessionId: string
    options: Record<string, string> | undefined
  }
): Promise<void> {
  const create = (options: Record<string, string> | undefined) =>
    handleStructuredAgentSessionCreate(
      CreateParams.parse(
        structuredAgentSessionCreateParams({
          sessionId: chat.sessionId,
          worktree: chat.worktreeId,
          agent: chat.agent,
          resumeFrom: { providerSessionId: chat.providerSessionId },
          ...(options ? { options } : {}),
          randomUuid: randomUUID
        })
      ),
      // This host's own create: no paired client narrows what it may open.
      { ...ctx, clientKind: undefined, clientCapabilities: undefined }
    )
  let answer: unknown = await create(chat.options)
  // Options the source chose may not exist here (another model list); the conversation still moves.
  if (refusalOf(answer) && chat.options) {
    answer = await create(undefined)
  }
  // Back where it once ran: the closed copy it left here still claims the conversation.
  const holder = conversationHolderOf(answer)
  if (holder && (await forgetChatLeftBehind(holder, chat.providerSessionId))) {
    answer = await create(chat.options)
    if (refusalOf(answer) && chat.options) {
      answer = await create(undefined)
    }
  }
  const refusal = refusalOf(answer)
  if (refusal) {
    throw new OrchestrationError(
      'session_archive_restore_failed',
      `The chat's worktree ${chat.worktreeId} was restored, but the chat could not open there (${refusal}).`
    )
  }
}

/** The chat a create was refused for, when the refusal is that it holds the conversation. */
function conversationHolderOf(answer: unknown): string | null {
  if (!answer || typeof answer !== 'object' || !('refusal' in answer)) {
    return null
  }
  const refusal: unknown = answer.refusal
  if (!refusal || typeof refusal !== 'object' || !('details' in refusal)) {
    return null
  }
  const details: unknown = refusal.details
  if (
    !details ||
    typeof details !== 'object' ||
    !('reason' in details) ||
    details.reason !== 'conversationHeldElsewhere' ||
    !('owner' in details)
  ) {
    return null
  }
  const owner: unknown = details.owner
  return owner &&
    typeof owner === 'object' &&
    'sessionId' in owner &&
    typeof owner.sessionId === 'string'
    ? owner.sessionId
    : null
}

function refusalOf(answer: unknown): string | null {
  if (
    answer &&
    typeof answer === 'object' &&
    'ok' in answer &&
    answer.ok === false &&
    'refusal' in answer
  ) {
    return JSON.stringify(answer.refusal)
  }
  return null
}
